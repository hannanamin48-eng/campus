<?php

namespace App\Controllers;

use App\Libraries\GoogleTokenVerifier;
use App\Libraries\SmtpMailer;
use RuntimeException;
use Throwable;

class Auth extends BaseController
{
    private $db;
    private ?GoogleTokenVerifier $googleVerifier = null;
    private ?SmtpMailer $mailer = null;

    public function initController($request, $response, $logger)
    {
        parent::initController($request, $response, $logger);
        $this->db = \Config\Database::connect();
        date_default_timezone_set('Asia/Karachi');
        $this->applyApiHeaders('GET, POST, OPTIONS');
    }

    public function config()
    {
        return $this->out([
            'google_client_id' => $this->googleClientId(),
            'email_otp' => $this->otpConfigured(),
        ]);
    }

    public function google()
    {
        $clientId = $this->googleClientId();
        if ($clientId === '') {
            return $this->err('Google Sign-in is not configured.', 503);
        }
        $in = $this->body();
        $credential = is_string($in['credential'] ?? null) ? trim($in['credential']) : '';
        if ($credential === '' || strlen($credential) > 16384) {
            return $this->err('A valid Google ID token is required.', 422);
        }

        try {
            $google = $this->googleVerifier()->verify($credential);
        } catch (Throwable $error) {
            return $this->err('Google Sign-in could not be verified.', 401);
        }

        $identity = $this->db->table('user_identities')
            ->where(['provider' => 'google', 'provider_user_id' => $google['sub']])
            ->get()->getRowArray();
        if ($identity) {
            $user = $this->db->table('users')->where('id', $identity['user_id'])->get()->getRowArray();
            if (!$user) {
                return $this->err('This Google account is not available.', 409);
            }
            return $this->out($this->signIn($user));
        }

        $existing = $this->db->table('users')->where('email', $google['email'])->get()->getRowArray();
        if ($existing) {
            return $this->err('An account already uses this email. Sign in with its existing method.', 409);
        }

        $eventId = (int) ($in['event_id'] ?? 0);
        $event = $eventId ? $this->activeEvent($eventId) : null;
        if (!$event) {
            return $this->err('Select an active event before creating a delegate account.', 422);
        }
        $name = $google['name'] !== '' ? $google['name'] : $this->fallbackName($google['email']);
        $passCode = $this->passCode();

        $this->db->transBegin();
        try {
            $this->db->table('users')->insert([
                'name' => $name,
                'email' => $google['email'],
                'password' => null,
                'role' => 'delegate',
                'email_verified_at' => date('Y-m-d H:i:s'),
            ]);
            $userId = (int) $this->db->insertID();
            $this->db->table('user_identities')->insert([
                'user_id' => $userId,
                'provider' => 'google',
                'provider_user_id' => $google['sub'],
                'email' => $google['email'],
            ]);
            $delegate = $this->insertDelegate($eventId, $userId, $name, $google['email'], '', '', '', $passCode);
            $this->db->table('event_members')->insert([
                'event_id' => $eventId,
                'user_id' => $userId,
                'role' => 'delegate',
                'status' => 'active',
            ]);
            if (!$this->db->transStatus()) {
                throw new RuntimeException('Google account transaction failed.');
            }
            $this->db->transCommit();
        } catch (Throwable $error) {
            $this->db->transRollback();
            if ($this->isDuplicate($error)) {
                return $this->err('This Google account or email is already registered.', 409);
            }
            throw $error;
        }

        $user = $this->db->table('users')->where('id', $userId)->get()->getRowArray();
        return $this->out(array_merge($this->signIn($user), [
            'pass_code' => $passCode,
            'event' => $this->publicEvent($event),
            'delegate' => $delegate,
        ]), 201);
    }

    public function requestOtp()
    {
        if (!$this->otpConfigured()) {
            return $this->err('Email code sign-in is not configured.', 503);
        }
        $in = $this->body();
        $email = strtolower($this->text($in['email'] ?? '', 120));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            return $this->err('Enter a valid email address.', 422);
        }

        $user = $this->db->table('users')->where('email', $email)->get()->getRowArray();
        $eventId = (int) ($in['event_id'] ?? 0);
        $registration = null;
        if ($user) {
            $purpose = 'login';
            $userId = (int) $user['id'];
            $eventId = null;
        } else {
            $event = $eventId ? $this->activeEvent($eventId) : null;
            if (!$event) {
                return $this->err('Select an active event before creating a delegate account.', 422);
            }
            $purpose = 'register';
            $userId = null;
            $registration = [
                'name' => $this->text($in['name'] ?? '', 100) ?: $this->fallbackName($email),
                'email' => $email,
                'company' => $this->text($in['company'] ?? '', 120),
                'phone' => $this->text($in['phone'] ?? '', 30),
                'designation' => $this->text($in['designation'] ?? '', 100),
            ];
        }

        $ipHash = hash_hmac('sha256', (string) $this->request->getIPAddress(), $this->otpKey());
        $since = date('Y-m-d H:i:s', time() - 3600);
        $emailRequests = (int) $this->db->table('email_otp_challenges')
            ->where('email', $email)->where('created_at >=', $since)->countAllResults();
        $ipRequests = (int) $this->db->table('email_otp_challenges')
            ->where('ip_hash', $ipHash)->where('created_at >=', $since)->countAllResults();
        if ($emailRequests >= 5 || $ipRequests >= 20) {
            return $this->err('Too many code requests. Try again later.', 429);
        }

        $latest = $this->db->table('email_otp_challenges')
            ->where('email', $email)->orderBy('created_at', 'DESC')->get()->getRowArray();
        if ($latest && strtotime($latest['created_at']) > time() - 60) {
            return $this->err('Wait 60 seconds before requesting another code.', 429);
        }

        $challengeId = $this->uuid();
        $code = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        $codeHash = hash_hmac('sha256', $challengeId . ':' . $code, $this->otpKey());
        $now = date('Y-m-d H:i:s');
        $this->db->table('email_otp_challenges')->where('email', $email)->where('consumed_at', null)
            ->update(['consumed_at' => $now]);
        $this->db->table('email_otp_challenges')->insert([
            'id' => $challengeId,
            'email' => $email,
            'purpose' => $purpose,
            'user_id' => $userId,
            'event_id' => $eventId,
            'registration_json' => $registration ? json_encode($registration, JSON_UNESCAPED_UNICODE) : null,
            'code_hash' => $codeHash,
            'expires_at' => date('Y-m-d H:i:s', time() + 600),
            'attempts' => 0,
            'consumed_at' => null,
            'ip_hash' => $ipHash,
            'created_at' => $now,
        ]);

        try {
            $this->mailer()->send($email, 'Your EventIntel sign-in code',
                "Your EventIntel verification code is: {$code}\n\n"
                . "It expires in 10 minutes. If you did not request this code, ignore this email.");
        } catch (Throwable $error) {
            $this->db->table('email_otp_challenges')->where('id', $challengeId)->delete();
            return $this->err('The code could not be sent. Check the email delivery settings and try again.', 502);
        }

        return $this->out([
            'challenge_id' => $challengeId,
            'expires_in' => 600,
            'resend_after' => 60,
            'message' => 'If the address can receive mail, a code has been sent.',
        ]);
    }

    public function verifyOtp()
    {
        if (!$this->otpConfigured()) {
            return $this->err('Email code sign-in is not configured.', 503);
        }
        $in = $this->body();
        $challengeId = is_string($in['challenge_id'] ?? null) ? trim($in['challenge_id']) : '';
        $code = is_string($in['code'] ?? null) ? trim($in['code']) : '';
        if (!preg_match('/^[a-f0-9-]{36}$/i', $challengeId) || !preg_match('/^\d{6}$/', $code)) {
            return $this->err('Invalid or expired code.', 422);
        }
        $challenge = $this->db->table('email_otp_challenges')->where('id', $challengeId)->get()->getRowArray();
        if (!$challenge || $challenge['consumed_at'] || strtotime($challenge['expires_at']) <= time()) {
            return $this->err('Invalid or expired code.', 401);
        }
        if ((int) $challenge['attempts'] >= 5) {
            $this->db->table('email_otp_challenges')->where('id', $challengeId)->update(['consumed_at' => date('Y-m-d H:i:s')]);
            return $this->err('Too many incorrect attempts. Request a new code.', 429);
        }
        $expected = hash_hmac('sha256', $challengeId . ':' . $code, $this->otpKey());
        if (!hash_equals($challenge['code_hash'], $expected)) {
            $this->db->transBegin();
            try {
                $locked = $this->db->query('SELECT * FROM email_otp_challenges WHERE id = ? FOR UPDATE', [$challengeId])->getRowArray();
                if (!$locked || $locked['consumed_at'] || strtotime($locked['expires_at']) <= time()) {
                    $this->db->transRollback();
                    return $this->err('Invalid or expired code.', 401);
                }
                if ((int) $locked['attempts'] >= 5) {
                    $this->db->table('email_otp_challenges')->where('id', $challengeId)->update(['consumed_at' => date('Y-m-d H:i:s')]);
                    $this->db->transCommit();
                    return $this->err('Too many incorrect attempts. Request a new code.', 429);
                }
                $attempts = (int) $locked['attempts'] + 1;
                $this->db->table('email_otp_challenges')->where('id', $challengeId)->update([
                    'attempts' => $attempts,
                    'consumed_at' => $attempts >= 5 ? date('Y-m-d H:i:s') : null,
                ]);
                if (!$this->db->transStatus()) {
                    throw new RuntimeException('OTP attempt transaction failed.');
                }
                $this->db->transCommit();
            } catch (Throwable $error) {
                $this->db->transRollback();
                throw $error;
            }
            return $this->err($attempts >= 5 ? 'Too many incorrect attempts. Request a new code.' : 'Invalid or expired code.', $attempts >= 5 ? 429 : 401);
        }

        $this->db->transBegin();
        try {
            $challenge = $this->db->query('SELECT * FROM email_otp_challenges WHERE id = ? AND consumed_at IS NULL FOR UPDATE', [$challengeId])->getRowArray();
            if (!$challenge || strtotime($challenge['expires_at']) <= time() || (int) $challenge['attempts'] >= 5) {
                throw new RuntimeException('Challenge is no longer available.');
            }
            $this->db->table('email_otp_challenges')->where('id', $challengeId)
                ->update(['consumed_at' => date('Y-m-d H:i:s')]);

            $passCode = null;
            $event = null;
            $delegate = null;
            if ($challenge['purpose'] === 'login') {
                $user = $this->db->table('users')->where('id', $challenge['user_id'])->get()->getRowArray();
                if (!$user) {
                    throw new RuntimeException('Challenge user is unavailable.');
                }
            } else {
                $registration = json_decode((string) $challenge['registration_json'], true);
                $event = $this->activeEvent((int) ($challenge['event_id'] ?? 0));
                if (!is_array($registration) || !$event || empty($registration['email'])) {
                    throw new RuntimeException('Registration challenge is invalid.');
                }
                if ($this->db->table('users')->where('email', $registration['email'])->countAllResults()) {
                    throw new RuntimeException('Account already exists.');
                }
                $name = $this->text($registration['name'] ?? '', 100) ?: $this->fallbackName($registration['email']);
                $passCode = $this->passCode();
                $this->db->table('users')->insert([
                    'name' => $name,
                    'email' => strtolower($registration['email']),
                    'password' => null,
                    'role' => 'delegate',
                    'email_verified_at' => date('Y-m-d H:i:s'),
                ]);
                $userId = (int) $this->db->insertID();
                $delegate = $this->insertDelegate((int) $event['id'], $userId, $name, strtolower($registration['email']),
                    $this->text($registration['company'] ?? '', 120), $this->text($registration['phone'] ?? '', 30),
                    $this->text($registration['designation'] ?? '', 100), $passCode);
                $this->db->table('event_members')->insert([
                    'event_id' => (int) $event['id'],
                    'user_id' => $userId,
                    'role' => 'delegate',
                    'status' => 'active',
                ]);
            }
            $this->db->table('users')->where('id', $user['id'] ?? $userId)->update([
                'failed_attempts' => 0,
                'locked_until' => null,
                'email_verified_at' => date('Y-m-d H:i:s'),
            ]);
            if (!$this->db->transStatus()) {
                throw new RuntimeException('Verification transaction failed.');
            }
            $this->db->transCommit();
        } catch (Throwable $error) {
            $this->db->transRollback();
            if ($this->isDuplicate($error)) {
                return $this->err('This email or pass code is already registered.', 409);
            }
            if ($error instanceof RuntimeException && $error->getMessage() === 'Challenge is no longer available.') {
                return $this->err('Invalid or expired code.', 401);
            }
            if ($error instanceof RuntimeException && $error->getMessage() === 'Account already exists.') {
                return $this->err('An account with this email already exists. Please sign in.', 409);
            }
            throw $error;
        }

        $user = $this->db->table('users')->where('id', $user['id'] ?? $userId)->get()->getRowArray();
        $result = $this->signIn($user);
        if ($passCode) {
            $result['pass_code'] = $passCode;
            $result['event'] = $this->publicEvent($event);
            $result['delegate'] = $delegate;
        }
        return $this->out($result, $passCode ? 201 : 200);
    }

    private function signIn(array $user): array
    {
        $this->db->table('users')->where('id', $user['id'])->update([
            'failed_attempts' => 0,
            'locked_until' => null,
        ]);
        return [
            'token' => $this->issueToken((int) $user['id']),
            'user' => $this->publicUser($user),
        ];
    }

    private function issueToken(int $userId): string
    {
        $token = bin2hex(random_bytes(32));
        $this->db->table('users')->where('id', $userId)->update([
            'token' => $token,
            'token_expires_at' => date('Y-m-d H:i:s', time() + 86400),
        ]);
        return $token;
    }

    private function insertDelegate(int $eventId, int $userId, string $name, string $email, string $company, string $phone, string $designation, string $passCode): array
    {
        $delegate = [
            'event_id' => $eventId,
            'user_id' => $userId,
            'pass_code' => $passCode,
            'name' => $name,
            'email' => $email,
            'company' => $company,
            'phone' => $phone,
            'designation' => $designation,
        ];
        $this->db->table('delegates')->insert($delegate);
        $delegate['id'] = (int) $this->db->insertID();
        $delegate['event_id'] = $eventId;
        $delegate['user_id'] = $userId;
        return $delegate;
    }

    private function activeEvent(int $eventId): ?array
    {
        if (!$eventId) {
            return null;
        }
        $event = $this->db->table('events')->where('id', $eventId)->get()->getRowArray();
        return $event && $event['status'] === 'active' ? $event : null;
    }

    private function googleVerifier(): GoogleTokenVerifier
    {
        return $this->googleVerifier ??= new GoogleTokenVerifier($this->googleClientId());
    }

    private function mailer(): SmtpMailer
    {
        return $this->mailer ??= SmtpMailer::fromEnvironment();
    }

    private function googleClientId(): string
    {
        return trim((string) env('GOOGLE_CLIENT_ID'));
    }

    private function otpConfigured(): bool
    {
        return strlen(trim((string) env('OTP_HMAC_KEY'))) >= 32
            && filter_var((string) env('MAIL_FROM_EMAIL'), FILTER_VALIDATE_EMAIL) !== false
            && trim((string) env('SMTP_HOST')) !== ''
            && (int) env('SMTP_PORT') > 0;
    }

    private function otpKey(): string
    {
        $key = (string) env('OTP_HMAC_KEY');
        if (strlen($key) < 32) {
            throw new RuntimeException('OTP_HMAC_KEY must be at least 32 characters.');
        }
        return $key;
    }

    private function publicUser(array $user): array
    {
        return [
            'id' => (int) $user['id'],
            'name' => $user['name'],
            'email' => $user['email'],
            'role' => $user['role'],
            'has_password' => !empty($user['password']),
        ];
    }

    private function publicEvent(array $event): array
    {
        return [
            'id' => (int) $event['id'],
            'name' => $event['name'],
            'event_date' => $event['event_date'],
            'venue' => $event['venue'],
            'description' => $event['description'],
            'status' => $event['status'],
        ];
    }

    private function fallbackName(string $email): string
    {
        $local = explode('@', $email)[0];
        $local = preg_replace('/[^A-Za-z0-9 ._-]/', '', $local);
        return mb_substr(trim($local) ?: 'Delegate', 0, 100);
    }

    private function passCode(): string
    {
        return 'D' . strtoupper(bin2hex(random_bytes(4)));
    }

    private function uuid(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);
        return substr($hex, 0, 8) . '-' . substr($hex, 8, 4) . '-' . substr($hex, 12, 4) . '-' . substr($hex, 16, 4) . '-' . substr($hex, 20);
    }

    private function isDuplicate(Throwable $error): bool
    {
        return (int) $error->getCode() === 1062 || str_contains(strtolower($error->getMessage()), 'duplicate');
    }

    private function body(): array
    {
        $data = $this->request->getJSON(true);
        return is_array($data) ? $data : [];
    }

    private function text($value, int $max): string
    {
        return mb_substr(trim((string) $value), 0, $max);
    }

    private function out(array $data, int $code = 200)
    {
        return $this->response->setStatusCode($code)->setJSON($data);
    }

    private function err(string $message, int $code = 400)
    {
        return $this->out(['error' => $message], $code);
    }
}
