<?php

namespace App\Libraries;

use Firebase\JWT\JWK;
use Firebase\JWT\JWT;
use RuntimeException;
use Throwable;

class GoogleTokenVerifier
{
    private string $clientId;
    private string $cachePath;
    private const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
    private const CACHE_TTL = 43200;
    private const STALE_CACHE_TTL = 172800;

    public function __construct(?string $clientId = null, ?string $cachePath = null)
    {
        $this->clientId = $clientId ?? (string) env('GOOGLE_CLIENT_ID');
        $this->cachePath = $cachePath ?? WRITEPATH . 'cache/google-jwks.json';
        JWT::$leeway = 30;
    }

    public function verify(string $credential): array
    {
        if ($this->clientId === '' || $credential === '') {
            throw new RuntimeException('Google Sign-in is not configured.');
        }

        try {
            $headers = new \stdClass();
            $payload = JWT::decode($credential, JWK::parseKeySet($this->keySet(), 'RS256'), $headers);
            if (($headers->alg ?? null) !== 'RS256') {
                throw new RuntimeException('Unsupported token algorithm.');
            }
            if (!in_array($payload->iss ?? '', ['accounts.google.com', 'https://accounts.google.com'], true)) {
                throw new RuntimeException('Invalid token issuer.');
            }
            $audience = $payload->aud ?? [];
            $audience = is_array($audience) ? $audience : [$audience];
            if (!in_array($this->clientId, $audience, true)) {
                throw new RuntimeException('Invalid token audience.');
            }
            $verified = $payload->email_verified ?? false;
            if (empty($payload->sub) || empty($payload->email) || !filter_var($payload->email, FILTER_VALIDATE_EMAIL)
                || ($verified !== true && $verified !== 'true' && $verified !== 1 && $verified !== '1')) {
                throw new RuntimeException('Token does not contain a verified Google account.');
            }

            return [
                'sub' => mb_substr((string) $payload->sub, 0, 255),
                'email' => strtolower(mb_substr((string) $payload->email, 0, 120)),
                'name' => mb_substr(trim((string) ($payload->name ?? '')), 0, 100),
            ];
        } catch (Throwable $error) {
            throw new RuntimeException('Google ID token verification failed.', 0, $error);
        }
    }

    private function keySet(): array
    {
        $cached = $this->readCache();
        if ($cached && (time() - (int) $cached['time']) <= self::CACHE_TTL) {
            return $cached['keys'];
        }

        try {
            $keys = $this->fetchKeys();
            $this->writeCache($keys);
            return $keys;
        } catch (Throwable $error) {
            if ($cached && (time() - (int) $cached['time']) <= self::STALE_CACHE_TTL) {
                return $cached['keys'];
            }
            throw $error;
        }
    }

    protected function fetchKeys(): array
    {
        if (!function_exists('curl_init')) {
            throw new RuntimeException('cURL is required for Google Sign-in.');
        }
        $handle = curl_init(self::JWKS_URL);
        curl_setopt_array($handle, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_TIMEOUT => 6,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_USERAGENT => 'EventIntel/1.0',
        ]);
        $body = curl_exec($handle);
        $status = (int) curl_getinfo($handle, CURLINFO_HTTP_CODE);
        $error = curl_error($handle);
        curl_close($handle);
        if ($body === false || $status !== 200) {
            throw new RuntimeException('Google signing keys could not be loaded: ' . $error);
        }
        $data = json_decode($body, true);
        if (!is_array($data) || empty($data['keys']) || !is_array($data['keys'])) {
            throw new RuntimeException('Google signing keys were invalid.');
        }
        return $data;
    }

    private function readCache(): ?array
    {
        if (!is_file($this->cachePath)) {
            return null;
        }
        $time = (int) @filemtime($this->cachePath);
        $data = json_decode((string) @file_get_contents($this->cachePath), true);
        if (!is_array($data) || empty($data['keys']) || !is_array($data['keys'])) {
            return null;
        }
        return ['time' => $time, 'keys' => $data];
    }

    private function writeCache(array $keys): void
    {
        $directory = dirname($this->cachePath);
        if (!is_dir($directory) && !mkdir($directory, 0700, true) && !is_dir($directory)) {
            throw new RuntimeException('Google key cache directory is not writable.');
        }
        $temporary = $this->cachePath . '.' . bin2hex(random_bytes(6)) . '.tmp';
        if (file_put_contents($temporary, json_encode(['keys' => $keys], JSON_UNESCAPED_SLASHES), LOCK_EX) === false) {
            throw new RuntimeException('Google key cache is not writable.');
        }
        chmod($temporary, 0600);
        if (!rename($temporary, $this->cachePath)) {
            @unlink($temporary);
            throw new RuntimeException('Google key cache could not be updated.');
        }
    }
}
