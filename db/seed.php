<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/../api/bootstrap.php';

$source = __DIR__ . '/../MenuMasterSoft/data/restaurants.json';
$data = json_decode((string)file_get_contents($source), true, 512, JSON_THROW_ON_ERROR);
$pdo = databaseConnection();

if ((int)$pdo->query('SELECT COUNT(*) FROM restaurants')->fetchColumn() !== 0) {
    fwrite(STDERR, "La carga inicial se cancela: ya existen restaurantes en la base de datos.\n");
    exit(1);
}

$timestamp = static function (int $minutesAgo): string {
    return date('Y-m-d H:i:s', time() - ($minutesAgo * 60));
};

try {
    $pdo->beginTransaction();

    $restaurantInsert = $pdo->prepare(
        'INSERT INTO restaurants
         (slug, name, cuisine, tagline, opening_hours, currency, hero_image, hero_color, latitude, longitude, default_table_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $categoryInsert = $pdo->prepare(
        'INSERT INTO menu_categories (restaurant_id, name, sort_order) VALUES (?, ?, ?)'
    );
    $itemInsert = $pdo->prepare(
        'INSERT INTO menu_items
         (restaurant_id, category_id, item_key, name, description, price, tag, color, icon, image_url, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $tableInsert = $pdo->prepare(
        'INSERT INTO restaurant_tables (restaurant_id, table_number) VALUES (?, ?)'
    );
    $tableStateUpdate = $pdo->prepare(
        'UPDATE restaurant_tables
         SET status = ?, guest_count = ?, seated_at = ?, bill_requested_at = ?
         WHERE restaurant_id = ? AND table_number = ?'
    );
    $staffInsert = $pdo->prepare(
        'INSERT INTO restaurant_staff
         (restaurant_id, staff_key, name, role_name, zone, color, is_locked, is_primary_waiter,
          access_code_hash, access_code_encrypted, access_code_digest)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $permissionInsert = $pdo->prepare(
        'INSERT INTO staff_permissions (staff_id, permission_code, is_allowed) VALUES (?, ?, ?)'
    );
    $orderInsert = $pdo->prepare(
        'INSERT INTO restaurant_orders
         (restaurant_id, table_id, order_number, source, status, payment_timing, payment_status, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $orderItemInsert = $pdo->prepare(
        'INSERT INTO order_items
         (restaurant_id, order_id, menu_item_id, item_name, quantity, unit_price)
         VALUES (?, ?, ?, ?, ?, ?)'
    );
    $statusInsert = $pdo->prepare(
        'INSERT INTO order_status_history (restaurant_id, order_id, status, changed_at) VALUES (?, ?, ?, ?)'
    );
    $paymentInsert = $pdo->prepare(
        'INSERT INTO payments (restaurant_id, payment_key, table_id, amount, method, paid_at)
         VALUES (?, ?, ?, ?, ?, ?)'
    );

    foreach ($data['restaurants'] as $restaurant) {
        $restaurantInsert->execute([
            $restaurant['id'], $restaurant['name'], $restaurant['cuisine'], $restaurant['tagline'],
            $restaurant['openingHours'], $restaurant['currency'], $restaurant['heroImage'] ?: null,
            $restaurant['heroColor'], $restaurant['latitude'] ?? null, $restaurant['longitude'] ?? null,
            $restaurant['defaultTableId'],
        ]);
        $restaurantId = (int)$pdo->lastInsertId();

        $categoryIds = [];
        foreach ($restaurant['categories'] as $position => $categoryName) {
            if ($categoryName === 'Todo') {
                continue;
            }
            $categoryInsert->execute([$restaurantId, $categoryName, $position]);
            $categoryIds[$categoryName] = (int)$pdo->lastInsertId();
        }

        $itemIds = [];
        foreach ($restaurant['menu'] as $position => $item) {
            $itemInsert->execute([
                $restaurantId, $categoryIds[$item['cat']], $item['id'], $item['name'], $item['desc'],
                $item['price'], $item['tag'] ?: null, $item['color'], $item['icon'],
                $item['imageUrl'] ?? null, $position,
            ]);
            $itemIds[$item['id']] = (int)$pdo->lastInsertId();
        }

        $tableIds = [];
        for ($number = 1; $number <= $restaurant['tableCount']; $number++) {
            $tableInsert->execute([$restaurantId, $number]);
            $tableIds[$number] = (int)$pdo->lastInsertId();
        }
        foreach ($restaurant['demo']['tables'] as $table) {
            $tableStateUpdate->execute([
                $table['state'], $table['guests'],
                $table['state'] === 'libre' ? null : $timestamp((int)$table['minutesAgo']),
                $table['state'] === 'cuenta' ? $timestamp((int)$table['minutesAgo']) : null,
                $restaurantId, $table['id'],
            ]);
        }

        $staffIds = [];
        foreach ($restaurant['staff'] as $person) {
            $accessCode = isWaiterRoleName((string)$person['role'])
                ? generateStaffAccessCode($pdo, $restaurantId)
                : null;
            $staffInsert->execute([
                $restaurantId, $person['id'], $person['name'], $person['role'], $person['zone'],
                $person['color'], !empty($person['locked']) ? 1 : 0,
                $person['id'] === $restaurant['primaryWaiterId'] ? 1 : 0,
                $accessCode['hash'] ?? null, $accessCode['encrypted'] ?? null, $accessCode['digest'] ?? null,
            ]);
            $staffId = (int)$pdo->lastInsertId();
            $staffIds[$person['id']] = $staffId;
            foreach (['pedidos', 'cobrar', 'carta'] as $permission) {
                $permissionInsert->execute([
                    $staffId, $permission, !empty($person['perms'][$permission]) ? 1 : 0,
                ]);
            }
        }

        foreach ($restaurant['demo']['orders'] as $position => $order) {
            $orderNumber = 'P-' . (1041 + $position);
            $orderInsert->execute([
                $restaurantId, $tableIds[$order['table']], $orderNumber, $order['source'],
                $order['status'], !empty($order['paid']) ? 'ahora' : 'final',
                !empty($order['paid']) ? 'pagado' : 'pendiente', $order['note'] ?? '',
                $timestamp((int)$order['minutesAgo']),
            ]);
            $orderId = (int)$pdo->lastInsertId();
            foreach ($order['items'] as $orderedItem) {
                $menuItem = $restaurant['menu'][array_search($orderedItem['id'], array_column($restaurant['menu'], 'id'), true)];
                $orderItemInsert->execute([
                    $restaurantId, $orderId, $itemIds[$orderedItem['id']], $menuItem['name'],
                    $orderedItem['qty'], $menuItem['price'],
                ]);
            }
            $statusInsert->execute([
                $restaurantId, $orderId, $order['status'], $timestamp((int)$order['minutesAgo']),
            ]);
        }

        foreach ($restaurant['demo']['payments'] as $position => $payment) {
            $methodMap = [
                'Tarjeta · móvil' => 'tarjeta_movil',
                'Bizum · móvil' => 'bizum_movil',
                'Datáfono' => 'datafono',
                'Efectivo' => 'efectivo',
            ];
            $paymentInsert->execute([
                $restaurantId, 'initial-' . ($position + 1), $tableIds[$payment['table']],
                $payment['amount'], $methodMap[$payment['method']] ?? 'otro',
                $timestamp((int)$payment['minutesAgo']),
            ]);
        }
    }

    $pdo->commit();
    fwrite(STDOUT, "Datos iniciales de restaurantes, cartas, mesas, equipo, pedidos y pagos cargados correctamente.\n");
} catch (Throwable $error) {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
    }
    fwrite(STDERR, "Error al cargar los datos iniciales: " . $error->getMessage() . "\n");
    exit(1);
}
