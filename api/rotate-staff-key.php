<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$configPath = __DIR__ . '/config.local.php';
if (!is_file($configPath)) {
    fwrite(STDERR, "api/config.local.php does not exist; run the staff key setup first.\n");
    exit(1);
}

$config = require $configPath;
if (!is_array($config)) {
    fwrite(STDERR, "api/config.local.php must return an array.\n");
    exit(1);
}

$staffKey = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
$config['staff_key_hash'] = password_hash($staffKey, PASSWORD_DEFAULT);
$config['staff_key_visible'] = $staffKey;
$content = "<?php\ndeclare(strict_types=1);\n\nreturn " . var_export($config, true) . ";\n";
if (file_put_contents($configPath, $content, LOCK_EX) === false) {
    fwrite(STDERR, "Could not update api/config.local.php.\n");
    exit(1);
}

echo "Staff access key rotated. It is visible only from localhost.\n";
echo "Staff access key: {$staffKey}\n";
