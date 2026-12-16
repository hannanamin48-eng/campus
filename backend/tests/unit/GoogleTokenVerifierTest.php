<?php

namespace Tests\Unit;

use App\Libraries\GoogleTokenVerifier;
use Firebase\JWT\JWT;
use PHPUnit\Framework\TestCase;
use RuntimeException;

final class GoogleTokenVerifierTest extends TestCase
{
    private string $cachePath;
    private string $privateKey;
    private array $jwks;

    protected function setUp(): void
    {
        $this->privateKey = <<<'PEM'
-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7FkLPC9UxWIPe
WR6xja2PMtk4Ic4jO2+pZjUYWT0zondXnB5qcBpF3LQAlWELgeOpW8xApdZz0Q9B
kfX+RLiVcEMSPzI/4gtseizKrbhwtMCHsC+dgCJII+hglGOdhwSgFAqWEVN3JgIY
nChlGZG6KR/hPkDMR7nj7vISQrKu9qad3GLbH+WTSpUNtR5Gpz+9xOCvpvaYLogt
brsymRv1bsjdRIBfPpn1k8bc8BFL6eT1dkr3kJZTR9BzKnLVYC1uOQUaoILgg8kb
pvv+9SuPamlPMdHLKpFP5wDTmI0OgeJFzy0J7ib1PqfwJKyfonKVqKa7wOI6AUyI
YB1YFzNrAgMBAAECggEAP2pLyg+6O6hDxq4Ru+CIyKXVQHQhAgtHDbYh4Dd7idGT
v2QhYTXPigfGEf6QbwyfpUwC/5TXDNn74F9/8SjNIoZzja9TMplGAwakwSzCfJ2g
Nz4u3aXNuQNG5NnXrFFUbYhtkDGeR6BgDIR+IsrYfTAsaLan0zaq2Yqoji0CkVBf
D63FGHKw32YcgHjnc82mKErWNAV12P3KojMbFZ9nJYtG8OCwiWOXALFJrgoy+rRM
n/ZGwb/eloMzavSvljFj/F4vUQN5KZR/zDIPzqaWdNRPgS/6iysX0wrGT3eI6OXF
0hbgr+zyGpvlSpUfdL92md7Xvp6e86JVIgUpVJfDCQKBgQD8EnonYZ7DxLaElmFF
k/dXix/XTjZVAs8DiEK3GrIPNKegtiPGl+0zVgAP0/IDLUS1TbzAVwUGI2+VHm4e
fQhlhw53v2LKSAOd5arCemMNpH7pq/YdfQ999Mq+wfnwSCiiCuVJN+2kldePVvNt
LP2BVFypVdit0glFjnl8E4ZPswKBgQC+AI5U3vtD+X5zwwG6L5DbJcc3hj1v8z2D
34nLiWQd4lNBHK+CVHZn2+JxVBKbpam9d3C5fTvyHQ0rB0sMSurtx4fmdqdC+ylc
IMbltnz7CRM9s/vKHkv+vmCENr18k9ezh4XescSPoWInR73f9KXEotM79lsyOCn8
ivqdQqPxaQKBgQChpYu2M3Dno/9TmUf5oYCtICekH6DR9UIhxsDZwQHMpHyWoBbj
JMxU7mKNw+HfzajRB2/yfBtZq2HD48bEQHQg/3H0ssO8al//YqeVnXxl5EYKvV7P
3EISCOf3WldYkj2UZJ5SzM3VjM22OxFRwtcyl5HweX/BP/74Hvyi57Zq5wKBgCk7
WafVU9WmeOiKMv/Cfr7v7dGA0ihPMtRBWFfREubhTIveu7+esKtNLlDFm9wnETTK
jK3UHYQnBcqGpKSgRWcgW7+JlDaW5pzViBQli+22RHSpcESmWnuHuM44StqUAsU0
7bor/anlrbU0fmHxZ1/KrehfR98YDRR+3G/wHD+xAoGADlXJ7c2JUbyjFE/j0ayO
qT5aU8lo3DzMttCJqK0kTO5L9AdQ/v0OnfVVj9dR+Hfk1efL0YxOzHtmEPETjeuS
ZXhSg1aMhHyUUmxDCJG/FVD+QcPKpmDLkl+gPOuzLLKxH2P92TKhVKvpyObT5OnS
XCTaT6tMYu82DQmWER+dHR0=
-----END PRIVATE KEY-----
PEM;
        $this->jwks = ['keys' => [[
            'kty' => 'RSA',
            'kid' => 'test-key',
            'alg' => 'RS256',
            'use' => 'sig',
            'n' => 'uxZCzwvVMViD3lkesY2tjzLZOCHOIztvqWY1GFk9M6J3V5weanAaRdy0AJVhC4HjqVvMQKXWc9EPQZH1_kS4lXBDEj8yP-ILbHosyq24cLTAh7AvnYAiSCPoYJRjnYcEoBQKlhFTdyYCGJwoZRmRuikf4T5AzEe54-7yEkKyrvamndxi2x_lk0qVDbUeRqc_vcTgr6b2mC6ILW67Mpkb9W7I3USAXz6Z9ZPG3PARS-nk9XZK95CWU0fQcypy1WAtbjkFGqCC4IPJG6b7_vUrj2ppTzHRyyqRT-cA05iNDoHiRc8tCe4m9T6n8CSsn6Jylaimu8DiOgFMiGAdWBczaw',
            'e' => 'AQAB',
        ]]];
        $this->cachePath = tempnam(sys_get_temp_dir(), 'eventintel-jwks-');
        file_put_contents($this->cachePath, json_encode($this->jwks));
    }

    protected function tearDown(): void
    {
        @unlink($this->cachePath);
    }

    public function testVerifiesSignedGoogleIdentity(): void
    {
        $token = $this->token(['email_verified' => true]);
        $verifier = new class('client-id', $this->cachePath) extends GoogleTokenVerifier {
            protected function fetchKeys(): array
            {
                throw new RuntimeException('Network must not be used for a fresh cached key set.');
            }
        };

        $identity = $verifier->verify($token);

        $this->assertSame('google-subject', $identity['sub']);
        $this->assertSame('delegate@example.com', $identity['email']);
        $this->assertSame('Test Delegate', $identity['name']);
    }

    public function testRejectsWrongAudience(): void
    {
        $token = $this->token(['aud' => 'another-client']);
        $verifier = new GoogleTokenVerifier('client-id', $this->cachePath);

        $this->expectException(RuntimeException::class);
        $verifier->verify($token);
    }

    public function testRejectsUnverifiedEmail(): void
    {
        $token = $this->token(['email_verified' => false]);
        $verifier = new GoogleTokenVerifier('client-id', $this->cachePath);

        $this->expectException(RuntimeException::class);
        $verifier->verify($token);
    }

    private function token(array $overrides = []): string
    {
        return JWT::encode(array_merge([
            'iss' => 'https://accounts.google.com',
            'aud' => 'client-id',
            'sub' => 'google-subject',
            'email' => 'delegate@example.com',
            'email_verified' => true,
            'name' => 'Test Delegate',
            'iat' => time(),
            'exp' => time() + 3600,
        ], $overrides), $this->privateKey, 'RS256', 'test-key');
    }

}
