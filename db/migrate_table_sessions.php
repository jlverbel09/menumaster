<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/../api/bootstrap.php';

$migrationPath = __DIR__ . '/migrate_table_sessions.sql';
$sql = file_get_contents($migrationPath);
if ($sql === false) {
    throw new RuntimeException('Could not read the table session migration.');
}

$pdo = databaseConnection();
foreach (explode(';', $sql) as $statement) {
    if (trim($statement) !== '') {
        $pdo->exec($statement);
    }
}

echo "Table session migration applied.\n";
