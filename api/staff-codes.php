<?php
declare(strict_types=1);

function staffCodeEncryptionKey(): string
{
    $config = localApiConfig();
    $encodedKey = $config['staff_code_encryption_key'] ?? getenv('MENUMASTER_STAFF_CODE_ENCRYPTION_KEY');
    $key = is_string($encodedKey) ? base64_decode($encodedKey, true) : false;

    if (!is_string($key) || strlen($key) !== 32) {
        throw new RuntimeException(
            'Configure staff_code_encryption_key before creating or migrating individual staff codes.'
        );
    }

    return $key;
}

function isWaiterRoleName(string $roleName): bool
{
    return in_array(strtolower(trim($roleName)), ['camarero', 'camarera', 'encargado', 'encargada'], true);
}

function encryptStaffAccessCode(string $code): string
{
    $key = staffCodeEncryptionKey();
    $iv = random_bytes(12);
    $tag = '';
    $encrypted = openssl_encrypt($code, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);

    if (!is_string($encrypted) || strlen($tag) !== 16) {
        throw new RuntimeException('Could not encrypt an individual staff access code.');
    }

    return base64_encode($iv . $tag . $encrypted);
}

function decryptStaffAccessCode(string $payload): string
{
    $packed = base64_decode($payload, true);
    if (!is_string($packed) || strlen($packed) < 29) {
        throw new RuntimeException('An individual staff access code has invalid encrypted data.');
    }

    $iv = substr($packed, 0, 12);
    $tag = substr($packed, 12, 16);
    $ciphertext = substr($packed, 28);
    $code = openssl_decrypt($ciphertext, 'aes-256-gcm', staffCodeEncryptionKey(), OPENSSL_RAW_DATA, $iv, $tag);

    if (!is_string($code)) {
        throw new RuntimeException('Could not decrypt an individual staff access code.');
    }

    return $code;
}

function staffAccessCodeDigest(string $code): string
{
    return hash_hmac('sha256', $code, staffCodeEncryptionKey());
}

/**
 * @return array{code:string, hash:string, encrypted:string, digest:string}
 */
function generateStaffAccessCode(PDO $pdo, int $restaurantId): array
{
    $lookup = $pdo->prepare(
        'SELECT staff_id FROM restaurant_staff WHERE restaurant_id = ? AND access_code_digest = ? LIMIT 1'
    );

    for ($attempt = 0; $attempt < 100; $attempt++) {
        $code = (string)random_int(100000, 999999);
        $digest = staffAccessCodeDigest($code);
        $lookup->execute([$restaurantId, $digest]);

        if ($lookup->fetchColumn() !== false) {
            continue;
        }

        return [
            'code' => $code,
            'hash' => password_hash($code, PASSWORD_DEFAULT),
            'encrypted' => encryptStaffAccessCode($code),
            'digest' => $digest,
        ];
    }

    throw new RuntimeException('Could not generate a unique individual staff access code.');
}
