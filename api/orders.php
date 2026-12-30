<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

try {
    $input = apiInput();
    $restaurantSlug = strtolower(trim((string)($input['restaurantId'] ?? '')));
    $tableNumber = filter_var($input['tableNumber'] ?? null, FILTER_VALIDATE_INT);
    $paymentTiming = $input['paymentTiming'] ?? 'final';
    $source = $input['source'] ?? 'cliente';
    $note = trim((string)($input['note'] ?? ''));
    $items = $input['items'] ?? null;

    if (!preg_match('/^[a-z0-9-]{1,80}$/', $restaurantSlug)
        || $tableNumber === false || $tableNumber < 1
        || !in_array($paymentTiming, ['ahora', 'final'], true)
        || !in_array($source, ['cliente', 'camarero'], true)
        || strlen($note) > 500
        || !is_array($items) || count($items) < 1 || count($items) > 50) {
        apiResponse(['error' => 'Revisa el restaurante, la mesa y los artículos del pedido.'], 400);
    }
    if ($source === 'camarero') {
        requireStaffAuth(true);
    }

    $quantities = [];
    foreach ($items as $item) {
        if (!is_array($item)
            || !isset($item['id'], $item['qty'])
            || !is_string($item['id'])
            || !preg_match('/^[\p{L}\p{N}_-]{1,100}$/u', $item['id'])
            || filter_var($item['qty'], FILTER_VALIDATE_INT) === false
            || (int)$item['qty'] < 1 || (int)$item['qty'] > 99) {
            apiResponse(['error' => 'Uno de los artículos del pedido no es válido.'], 400);
        }
        $quantities[$item['id']] = ($quantities[$item['id']] ?? 0) + (int)$item['qty'];
        if ($quantities[$item['id']] > 99) {
            apiResponse(['error' => 'La cantidad máxima por artículo es 99.'], 400);
        }
    }

    $methodMap = [
        'tarjeta' => 'tarjeta_movil',
        'bizum' => 'bizum_movil',
        'tarjeta_movil' => 'tarjeta_movil',
        'bizum_movil' => 'bizum_movil',
        'datafono' => 'datafono',
        'efectivo' => 'efectivo',
    ];
    $paymentMethod = $methodMap[$input['paymentMethod'] ?? 'tarjeta'] ?? null;
    if ($paymentTiming === 'ahora' && $paymentMethod === null) {
        apiResponse(['error' => 'El método de pago no es válido.'], 400);
    }

    $pdo = databaseConnection();
    $restaurantQuery = $pdo->prepare('SELECT restaurant_id FROM restaurants WHERE slug = ?');
    $restaurantQuery->execute([$restaurantSlug]);
    $restaurantId = $restaurantQuery->fetchColumn();
    if ($restaurantId === false) {
        $pdo->rollBack();
        apiResponse(['error' => 'No existe ese restaurante.'], 404);
    }
    $restaurantId = (int)$restaurantId;
    if ($source === 'camarero') {
        requireRestaurantStaffAccess($pdo, $restaurantId, 'pedidos');
    }
    $pdo->beginTransaction();

    $tableQuery = $pdo->prepare(
        'SELECT table_id, status FROM restaurant_tables
         WHERE restaurant_id = ? AND table_number = ? FOR UPDATE'
    );
    $tableQuery->execute([$restaurantId, $tableNumber]);
    $table = $tableQuery->fetch();
    if (!$table) {
        $pdo->rollBack();
        apiResponse(['error' => 'La mesa seleccionada no existe en este restaurante.'], 404);
    }
    if ($source === 'cliente'
        && !validTableSessionToken($pdo, $restaurantId, (int)$table['table_id'], $input['tableToken'] ?? null)) {
        $pdo->rollBack();
        apiResponse(['error' => 'Verifica el PIN temporal de esta mesa antes de enviar el pedido.'], 403);
    }

    $menuQuery = $pdo->prepare(
        'SELECT menu_item_id, name, price FROM menu_items
         WHERE restaurant_id = ? AND item_key = ? AND is_available = 1'
    );
    $orderItems = [];
    $totalCents = 0;
    foreach ($quantities as $itemKey => $quantity) {
        $menuQuery->execute([$restaurantId, $itemKey]);
        $menuItem = $menuQuery->fetch();
        if (!$menuItem) {
            $pdo->rollBack();
            apiResponse(['error' => 'Uno de los platos ya no está disponible. Actualiza la carta e inténtalo de nuevo.'], 409);
        }
        $unitPrice = (float)$menuItem['price'];
        $totalCents += (int)round($unitPrice * 100) * $quantity;
        $orderItems[] = [
            'menuItemId' => (int)$menuItem['menu_item_id'],
            'name' => $menuItem['name'],
            'quantity' => $quantity,
            'unitPrice' => $unitPrice,
        ];
    }

    $orderNumber = 'P-' . strtoupper(bin2hex(random_bytes(6)));
    $paymentStatus = $paymentTiming === 'ahora' ? 'pagado' : 'pendiente';
    $orderInsert = $pdo->prepare(
        'INSERT INTO restaurant_orders
         (restaurant_id, table_id, order_number, source, status, payment_timing, payment_status, note)
         VALUES (?, ?, ?, ?, "nuevo", ?, ?, ?)'
    );
    $orderInsert->execute([
        $restaurantId, (int)$table['table_id'], $orderNumber, $source,
        $paymentTiming, $paymentStatus, $note,
    ]);
    $orderId = (int)$pdo->lastInsertId();

    $itemInsert = $pdo->prepare(
        'INSERT INTO order_items
         (restaurant_id, order_id, menu_item_id, item_name, quantity, unit_price)
         VALUES (?, ?, ?, ?, ?, ?)'
    );
    foreach ($orderItems as $orderItem) {
        $itemInsert->execute([
            $restaurantId, $orderId, $orderItem['menuItemId'], $orderItem['name'],
            $orderItem['quantity'], $orderItem['unitPrice'],
        ]);
    }

    $historyInsert = $pdo->prepare(
        'INSERT INTO order_status_history (restaurant_id, order_id, status) VALUES (?, ?, "nuevo")'
    );
    $historyInsert->execute([$restaurantId, $orderId]);

    if ($paymentTiming === 'ahora') {
        $paymentInsert = $pdo->prepare(
            'INSERT INTO payments (restaurant_id, payment_key, table_id, amount, method)
             VALUES (?, ?, ?, ?, ?)'
        );
        $paymentInsert->execute([
            $restaurantId, 'order-' . $orderNumber, (int)$table['table_id'],
            $totalCents / 100, $paymentMethod,
        ]);
        $paymentId = (int)$pdo->lastInsertId();
        $allocationInsert = $pdo->prepare(
            'INSERT INTO payment_order_allocations (restaurant_id, payment_id, order_id, amount)
             VALUES (?, ?, ?, ?)'
        );
        $allocationInsert->execute([$restaurantId, $paymentId, $orderId, $totalCents / 100]);
    }

    $tableUpdate = $pdo->prepare(
        'UPDATE restaurant_tables
         SET status = "ocupada",
             guest_count = IF(status = "libre", 2, guest_count),
             seated_at = COALESCE(seated_at, NOW()),
             bill_requested_at = NULL
         WHERE restaurant_id = ? AND table_id = ?'
    );
    $tableUpdate->execute([$restaurantId, (int)$table['table_id']]);

    $pdo->commit();
    apiResponse([
        'order' => [
            'id' => $orderNumber,
            'table' => $tableNumber,
            'items' => array_map(static function (array $item): array {
                return ['id' => $item['menuItemId'], 'name' => $item['name'], 'qty' => $item['quantity']];
            }, $orderItems),
            'total' => $totalCents / 100,
            'status' => 'nuevo',
            'paymentStatus' => $paymentStatus,
            'paymentTiming' => $paymentTiming,
            'source' => $source,
        ],
    ], 201);
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    apiFailure($error);
}
