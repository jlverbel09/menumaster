<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$configPath = __DIR__ . '/config.local.php';
if (!is_file($configPath)) {
    throw new RuntimeException('Create api/config.local.php before setting up the staff code key.');
}

$config = require $configPath;
if (!is_array($config)) {
    throw new RuntimeException('api/config.local.php must return an array.');
}

$existingKey = $config['staff_code_encryption_key'] ?? null;
if (is_string($existingKey) && strlen((string)base64_decode($existingKey, true)) === 32) {
    echo "Staff code encryption key is already configured; it was left unchanged.\n";
    exit;
}

$config['staff_code_encryption_key'] = base64_encode(random_bytes(32));
$written = file_put_contents(
    $configPath,
    "<?php\nreturn " . var_export($config, true) . ";\n",
    LOCK_EX
);

if ($written === false) {
    throw new RuntimeException('Could not save the staff code encryption key to api/config.local.php.');
}

echo "Staff code encryption key generated and stored in api/config.local.php.\n";
