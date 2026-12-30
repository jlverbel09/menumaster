<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$configPath = __DIR__ . '/config.local.php';
if (is_file($configPath)) {
    fwrite(STDERR, "api/config.local.php already exists; it was not changed.\n");
    exit(1);
}

$publicBaseUrl = rtrim(trim((string)(getenv('MENUMASTERSOFT_PUBLIC_URL') ?: '')), '/');
if ($publicBaseUrl !== '') {
    $scheme = strtolower((string)parse_url($publicBaseUrl, PHP_URL_SCHEME));
    if (filter_var($publicBaseUrl, FILTER_VALIDATE_URL) === false
        || !in_array($scheme, ['http', 'https'], true)) {
        fwrite(STDERR, "MENUMASTERSOFT_PUBLIC_URL must be a valid HTTP or HTTPS URL.\n");
        exit(1);
    }
}

$staffKey = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
$config = [
    'staff_key_hash' => password_hash($staffKey, PASSWORD_DEFAULT),
    'staff_key_visible' => $staffKey,
    'staff_code_encryption_key' => base64_encode(random_bytes(32)),
    'public_base_url' => $publicBaseUrl,
];
$content = "<?php\ndeclare(strict_types=1);\n\nreturn " . var_export($config, true) . ";\n";
if (file_put_contents($configPath, $content, LOCK_EX) === false) {
    fwrite(STDERR, "Could not write api/config.local.php.\n");
    exit(1);
}

echo "Staff access key (shown only once): {$staffKey}\n";
