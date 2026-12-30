<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/../api/bootstrap.php';

$migrationPath = __DIR__ . '/migrate_staff_login_attempts.sql';
$sql = file_get_contents($migrationPath);
if ($sql === false) {
    throw new RuntimeException('Could not read the staff login attempts migration.');
}

$pdo = databaseConnection();
foreach (explode(';', $sql) as $statement) {
    if (trim($statement) !== '') {
        $pdo->exec($statement);
    }
}

echo "Staff login attempts migration applied.\n";
