<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/../api/bootstrap.php';

$pdo = databaseConnection();
staffCodeEncryptionKey();

$restaurantColumns = $pdo->query('SHOW COLUMNS FROM restaurants')->fetchAll(PDO::FETCH_COLUMN, 0);
if (!in_array('latitude', $restaurantColumns, true)) {
    $pdo->exec('ALTER TABLE restaurants ADD COLUMN latitude DECIMAL(10,7) NULL AFTER hero_color');
}
if (!in_array('longitude', $restaurantColumns, true)) {
    $pdo->exec('ALTER TABLE restaurants ADD COLUMN longitude DECIMAL(10,7) NULL AFTER latitude');
}

$staffColumns = $pdo->query('SHOW COLUMNS FROM restaurant_staff')->fetchAll(PDO::FETCH_COLUMN, 0);
if (!in_array('access_code_hash', $staffColumns, true)) {
    $pdo->exec('ALTER TABLE restaurant_staff ADD COLUMN access_code_hash VARCHAR(255) NULL AFTER is_primary_waiter');
}
if (!in_array('access_code_encrypted', $staffColumns, true)) {
    $pdo->exec('ALTER TABLE restaurant_staff ADD COLUMN access_code_encrypted TEXT NULL AFTER access_code_hash');
}
if (!in_array('access_code_digest', $staffColumns, true)) {
    $pdo->exec('ALTER TABLE restaurant_staff ADD COLUMN access_code_digest CHAR(64) NULL AFTER access_code_encrypted');
}

$indexes = $pdo->query("SHOW INDEX FROM restaurant_staff WHERE Key_name = 'uq_restaurant_staff_access_code_digest'")
    ->fetchAll(PDO::FETCH_ASSOC);
if ($indexes === []) {
    $pdo->exec(
        'CREATE UNIQUE INDEX uq_restaurant_staff_access_code_digest
         ON restaurant_staff (restaurant_id, access_code_digest)'
    );
}

$locationUpdate = $pdo->prepare(
    'UPDATE restaurants SET latitude = ?, longitude = ?
     WHERE slug = ? AND latitude IS NULL AND longitude IS NULL'
);
$locationUpdate->execute([40.428977, -3.645443, 'nazca']);

$staffRows = $pdo->query(
    'SELECT staff_id, restaurant_id, role_name, access_code_hash, access_code_encrypted, access_code_digest
     FROM restaurant_staff WHERE is_active = 1'
)->fetchAll(PDO::FETCH_ASSOC);
$staffUpdate = $pdo->prepare(
    'UPDATE restaurant_staff
     SET access_code_hash = ?, access_code_encrypted = ?, access_code_digest = ?
     WHERE staff_id = ?'
);
$migratedCodes = 0;

foreach ($staffRows as $staff) {
    if (!isWaiterRoleName((string)$staff['role_name'])) {
        continue;
    }
    if (
        $staff['access_code_hash'] !== null
        && $staff['access_code_encrypted'] !== null
        && $staff['access_code_digest'] !== null
    ) {
        continue;
    }

    $code = generateStaffAccessCode($pdo, (int)$staff['restaurant_id']);
    $staffUpdate->execute([
        $code['hash'],
        $code['encrypted'],
        $code['digest'],
        (int)$staff['staff_id'],
    ]);
    $migratedCodes++;
}

echo "Restaurant location and staff access code migration completed. Individual codes created: {$migratedCodes}.\n";
