<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

try {
    requireStaffAuth(true);
    $input = apiInput();
    $restaurantSlug = strtolower(trim((string)($input['restaurantId'] ?? '')));
    $orderNumber = trim((string)($input['orderId'] ?? ''));
    $nextStatus = $input['status'] ?? '';
    $previousStatuses = [
        'preparando' => 'nuevo',
        'listo' => 'preparando',
        'entregado' => 'listo',
    ];

    if (!preg_match('/^[a-z0-9-]{1,80}$/', $restaurantSlug)
        || !preg_match('/^[a-zA-Z0-9-]{1,40}$/', $orderNumber)
        || !isset($previousStatuses[$nextStatus])) {
        apiResponse(['error' => 'El restaurante, el pedido o el nuevo estado no son válidos.'], 400);
    }

    $pdo = databaseConnection();
    $restaurantQuery = $pdo->prepare('SELECT restaurant_id FROM restaurants WHERE slug = ?');
    $restaurantQuery->execute([$restaurantSlug]);
    $restaurantId = $restaurantQuery->fetchColumn();
    if ($restaurantId === false) {
        apiResponse(['error' => 'No existe ese restaurante.'], 404);
    }
    if (isWaiterStaffAuthenticated()) {
        requireRestaurantStaffAccess($pdo, (int)$restaurantId, 'pedidos');
        if ($nextStatus !== 'entregado') {
            apiResponse(['error' => 'El acceso individual de camarero solo permite marcar pedidos como entregados.'], 403);
        }
    } else {
        requireSharedStaffAuth(true);
    }

    $pdo->beginTransaction();
    $orderQuery = $pdo->prepare(
        'SELECT o.order_id, o.restaurant_id, o.status
         FROM restaurant_orders o
         INNER JOIN restaurants r ON r.restaurant_id = o.restaurant_id
         WHERE r.slug = ? AND o.order_number = ? FOR UPDATE'
    );
    $orderQuery->execute([$restaurantSlug, $orderNumber]);
    $order = $orderQuery->fetch();
    if (!$order) {
        $pdo->rollBack();
        apiResponse(['error' => 'No existe ese pedido.'], 404);
    }
    if ($order['status'] !== $previousStatuses[$nextStatus]) {
        $pdo->rollBack();
        apiResponse(['error' => 'El pedido cambió en otra pantalla. Actualiza la página e inténtalo de nuevo.'], 409);
    }

    $update = $pdo->prepare('UPDATE restaurant_orders SET status = ? WHERE order_id = ?');
    $update->execute([$nextStatus, (int)$order['order_id']]);
    $history = $pdo->prepare(
        'INSERT INTO order_status_history (restaurant_id, order_id, status)
         SELECT restaurant_id, order_id, ? FROM restaurant_orders WHERE order_id = ?'
    );
    $history->execute([$nextStatus, (int)$order['order_id']]);
    $pdo->commit();

    apiResponse(['orderId' => $orderNumber, 'status' => $nextStatus]);
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    apiFailure($error);
}
