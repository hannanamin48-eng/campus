<?php

namespace App\Libraries;

use RuntimeException;

class SmtpMailer
{
    private string $host;
    private int $port;
    private string $username;
    private string $password;
    private string $crypto;
    private string $fromEmail;
    private string $fromName;

    public function __construct(array $config)
    {
        $this->host = trim((string) ($config['host'] ?? ''));
        $this->port = (int) ($config['port'] ?? 0);
        $this->username = (string) ($config['username'] ?? '');
        $this->password = (string) ($config['password'] ?? '');
        $this->crypto = strtolower(trim((string) ($config['crypto'] ?? 'tls')));
        $this->fromEmail = strtolower(trim((string) ($config['from_email'] ?? '')));
        $this->fromName = trim((string) ($config['from_name'] ?? 'EventIntel'));
    }

    public static function fromEnvironment(): self
    {
        return new self([
            'host' => env('SMTP_HOST'),
            'port' => env('SMTP_PORT'),
            'username' => env('SMTP_USER'),
            'password' => env('SMTP_PASS'),
            'crypto' => env('SMTP_CRYPTO'),
            'from_email' => env('MAIL_FROM_EMAIL'),
            'from_name' => env('MAIL_FROM_NAME'),
        ]);
    }

    public function isConfigured(): bool
    {
        return $this->host !== '' && $this->port > 0 && filter_var($this->fromEmail, FILTER_VALIDATE_EMAIL) !== false;
    }

    public function send(string $to, string $subject, string $body): void
    {
        if (!$this->isConfigured() || !filter_var($to, FILTER_VALIDATE_EMAIL)) {
            throw new RuntimeException('SMTP delivery is not configured correctly.');
        }

        $socket = $this->connect();
        try {
            $this->expect($socket, 220);
            $hostname = preg_replace('/[^A-Za-z0-9.-]/', '', gethostname() ?: 'eventintel.local');
            $this->command($socket, 'EHLO ' . $hostname, 250);
            if ($this->crypto === 'tls') {
                $this->command($socket, 'STARTTLS', 220);
                if (!stream_socket_enable_crypto($socket, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) {
                    throw new RuntimeException('SMTP TLS negotiation failed.');
                }
                $this->command($socket, 'EHLO ' . $hostname, 250);
            }
            if ($this->username !== '') {
                $this->command($socket, 'AUTH LOGIN', 334);
                $this->command($socket, base64_encode($this->username), 334);
                $this->command($socket, base64_encode($this->password), 235);
            }
            $this->command($socket, 'MAIL FROM:<' . $this->fromEmail . '>', 250);
            $this->command($socket, 'RCPT TO:<' . $to . '>', [250, 251]);
            $this->command($socket, 'DATA', 354);

            $from = $this->fromName === '' ? $this->fromEmail : $this->encodeHeader($this->fromName) . ' <' . $this->fromEmail . '>';
            $message = implode("\r\n", [
                'From: ' . $from,
                'To: ' . $to,
                'Subject: ' . $this->encodeHeader($subject),
                'Date: ' . date(DATE_RFC2822),
                'Message-ID: <' . bin2hex(random_bytes(12)) . '@eventintel.local>',
                'MIME-Version: 1.0',
                'Content-Type: text/plain; charset=UTF-8',
                'Content-Transfer-Encoding: 8bit',
                '',
                preg_replace('/\r\n|\r|\n/', "\r\n", trim($body)),
                '.',
                '',
            ]);
            $this->write($socket, $message);
            $this->expect($socket, 250);
            @fwrite($socket, "QUIT\r\n");
        } finally {
            fclose($socket);
        }
    }

    private function connect()
    {
        if (!in_array($this->crypto, ['', 'none', 'tls', 'ssl'], true)) {
            throw new RuntimeException('Unsupported SMTP encryption setting.');
        }
        $scheme = $this->crypto === 'ssl' ? 'ssl' : 'tcp';
        $context = stream_context_create(['ssl' => [
            'verify_peer' => true,
            'verify_peer_name' => true,
            'allow_self_signed' => false,
        ]]);
        $socket = @stream_socket_client(
            $scheme . '://' . $this->host . ':' . $this->port,
            $errorCode,
            $errorMessage,
            8,
            STREAM_CLIENT_CONNECT,
            $context
        );
        if (!$socket) {
            throw new RuntimeException('SMTP connection failed.');
        }
        stream_set_timeout($socket, 10);
        return $socket;
    }

    private function command($socket, string $command, int|array $expected): void
    {
        $this->write($socket, $command . "\r\n");
        $this->expect($socket, $expected);
    }

    private function expect($socket, int|array $expected): void
    {
        $codes = is_array($expected) ? $expected : [$expected];
        $response = '';
        while (($line = fgets($socket, 1024)) !== false) {
            $response .= $line;
            if (strlen($line) < 4 || $line[3] !== '-') {
                break;
            }
        }
        $code = (int) substr($response, 0, 3);
        if (!in_array($code, $codes, true)) {
            throw new RuntimeException('SMTP server rejected the mail request.');
        }
    }

    private function write($socket, string $data): void
    {
        if (fwrite($socket, $data) === false) {
            throw new RuntimeException('SMTP write failed.');
        }
    }

    private function encodeHeader(string $value): string
    {
        $value = str_replace(["\r", "\n"], ' ', $value);
        return preg_match('/[^\x20-\x7E]/', $value) ? '=?UTF-8?B?' . base64_encode($value) . '?=' : $value;
    }
}
