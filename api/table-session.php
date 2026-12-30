<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

try {
    $input = apiInput();
    $action = $input['action'] ?? '';
    $restaurantSlug = strtolower(trim((string)($input['restaurantId'] ?? '')));
    $tableNumber = filter_var($input['tableNumber'] ?? null, FILTER_VALIDATE_INT);
    if (!preg_match('/^[a-z0-9-]{1,80}$/', $restaurantSlug)
        || $tableNumber === false || $tableNumber < 1) {
        apiResponse(['error' => 'El restaurante o el número de mesa no son válidos.'], 400);
    }

    if ($action === 'open') {
        requireStaffAuth(true);
    } elseif (!in_array($action, ['verify', 'status'], true)) {
        apiResponse(['error' => 'La acción de sesión no es válida.'], 400);
    }

    $pdo = databaseConnection();
    $restaurantQuery = $pdo->prepare('SELECT restaurant_id FROM restaurants WHERE slug = ?');
    $restaurantQuery->execute([$restaurantSlug]);
    $restaurantId = $restaurantQuery->fetchColumn();
    if ($restaurantId === false) {
        apiResponse(['error' => 'No existe ese restaurante.'], 404);
    }
    $restaurantId = (int)$restaurantId;
    if ($action === 'open') {
        requireRestaurantStaffAccess($pdo, $restaurantId, 'pedidos');
    }

    $tableQuery = $pdo->prepare(
        'SELECT table_id FROM restaurant_tables
         WHERE restaurant_id = ? AND table_number = ?'
    );
    $tableQuery->execute([$restaurantId, $tableNumber]);
    $tableId = $tableQuery->fetchColumn();
    if ($tableId === false) {
        apiResponse(['error' => 'No existe esa mesa en este restaurante.'], 404);
    }
    $tableId = (int)$tableId;

    if ($action === 'open') {
        $pdo->beginTransaction();
        $lockTable = $pdo->prepare(
            'SELECT table_id FROM restaurant_tables
             WHERE restaurant_id = ? AND table_id = ? FOR UPDATE'
        );
        $lockTable->execute([$restaurantId, $tableId]);
        $closeOldSessions = $pdo->prepare(
            'UPDATE table_sessions SET closed_at = NOW()
             WHERE restaurant_id = ? AND table_id = ? AND closed_at IS NULL'
        );
        $closeOldSessions->execute([$restaurantId, $tableId]);

        $pin = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
        $sessionInsert = $pdo->prepare(
            'INSERT INTO table_sessions (restaurant_id, table_id, pin_hash, expires_at)
             VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 12 HOUR))'
        );
        $sessionInsert->execute([$restaurantId, $tableId, tablePinDigest($pin)]);
        $pdo->commit();
        apiResponse(['tableNumber' => $tableNumber, 'pin' => $pin, 'expiresInMinutes' => 720]);
    }

    if ($action === 'verify') {
        $pin = $input['pin'] ?? null;
        if (!is_string($pin) || !preg_match('/^[0-9]{6}$/', $pin)) {
            apiResponse(['error' => 'Introduce el PIN temporal de seis cifras.'], 400);
        }

        $pdo->beginTransaction();
        $sessionQuery = $pdo->prepare(
            'SELECT session_id, pin_hash FROM table_sessions
             WHERE restaurant_id = ? AND table_id = ? AND closed_at IS NULL
               AND expires_at > NOW()
             ORDER BY session_id DESC LIMIT 1 FOR UPDATE'
        );
        $sessionQuery->execute([$restaurantId, $tableId]);
        $tableSession = $sessionQuery->fetch();
        if (!$tableSession) {
            $pdo->rollBack();
            apiResponse(['error' => 'Esta mesa no tiene una sesión abierta. Pide al camarero que la active.'], 409);
        }

        $sessionId = (int)$tableSession['session_id'];
        $ipHash = hash('sha256', (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
        $attemptQuery = $pdo->prepare(
            'SELECT window_started_at, failed_attempts, blocked_until
             FROM table_session_pin_attempts
             WHERE session_id = ? AND ip_hash = ? FOR UPDATE'
        );
        $attemptQuery->execute([$sessionId, $ipHash]);
        $attempt = $attemptQuery->fetch();
        if ($attempt && $attempt['blocked_until'] !== null && strtotime($attempt['blocked_until']) > time()) {
            $pdo->rollBack();
            apiResponse(['error' => 'Demasiados intentos. Pide al camarero que genere un PIN nuevo.'], 429);
        }

        if (!hash_equals($tableSession['pin_hash'], tablePinDigest($pin))) {
            $now = time();
            $windowExpired = !$attempt || strtotime($attempt['window_started_at']) < $now - 600;
            $failedAttempts = $windowExpired ? 1 : (int)$attempt['failed_attempts'] + 1;
            $blockedUntil = $failedAttempts >= 5 ? date('Y-m-d H:i:s', $now + 300) : null;
            if ($attempt) {
                $attemptUpdate = $pdo->prepare(
                    'UPDATE table_session_pin_attempts
                     SET window_started_at = ?, failed_attempts = ?, blocked_until = ?
                     WHERE session_id = ? AND ip_hash = ?'
                );
                $attemptUpdate->execute([
                    $windowExpired ? date('Y-m-d H:i:s') : $attempt['window_started_at'],
                    $failedAttempts, $blockedUntil, $sessionId, $ipHash,
                ]);
            } else {
                $attemptInsert = $pdo->prepare(
                    'INSERT INTO table_session_pin_attempts
                     (session_id, ip_hash, window_started_at, failed_attempts, blocked_until)
                     VALUES (?, ?, NOW(), 1, NULL)'
                );
                $attemptInsert->execute([$sessionId, $ipHash]);
            }
            $pdo->commit();
            apiResponse([
                'error' => $blockedUntil === null
                    ? 'PIN incorrecto. Pide el código al camarero.'
                    : 'Demasiados intentos. Pide al camarero que genere un PIN nuevo.',
            ], $blockedUntil === null ? 401 : 429);
        }

        $attemptDelete = $pdo->prepare(
            'DELETE FROM table_session_pin_attempts WHERE session_id = ? AND ip_hash = ?'
        );
        $attemptDelete->execute([$sessionId, $ipHash]);
        $accessToken = bin2hex(random_bytes(32));
        $tokenInsert = $pdo->prepare(
            'INSERT INTO table_session_tokens (token_hash, session_id, expires_at)
             SELECT ?, session_id, expires_at FROM table_sessions WHERE session_id = ?'
        );
        $tokenInsert->execute([hash('sha256', $accessToken), $sessionId]);
        $pdo->commit();
        apiResponse(['accessToken' => $accessToken, 'expiresInMinutes' => 720]);
    }

    $accessToken = $input['accessToken'] ?? null;
    if (!is_string($accessToken) || !preg_match('/^[a-f0-9]{64}$/', $accessToken)) {
        apiResponse(['active' => false], 401);
    }
    $activeSessionQuery = $pdo->prepare(
        'SELECT ts.session_id, ts.created_at, ts.expires_at
         FROM table_session_tokens tst
         INNER JOIN table_sessions ts ON ts.session_id = tst.session_id
         WHERE tst.token_hash = ? AND tst.expires_at > NOW()
           AND ts.restaurant_id = ? AND ts.table_id = ?
           AND ts.closed_at IS NULL AND ts.expires_at > NOW()
         LIMIT 1'
    );
    $activeSessionQuery->execute([hash('sha256', $accessToken), $restaurantId, $tableId]);
    $activeSession = $activeSessionQuery->fetch();
    if (!$activeSession) {
        apiResponse(['active' => false], 401);
    }

    $orderQuery = $pdo->prepare(
        'SELECT o.order_number AS id, o.status, o.payment_timing AS paymentTiming,
                o.payment_status AS paymentStatus,
                COALESCE(SUM(oi.quantity * oi.unit_price), 0) AS total
         FROM restaurant_orders o
         LEFT JOIN order_items oi
           ON oi.restaurant_id = o.restaurant_id AND oi.order_id = o.order_id
         WHERE o.restaurant_id = ? AND o.table_id = ?
           AND o.created_at >= ? AND o.status <> "cancelado"
         GROUP BY o.order_id
         ORDER BY o.created_at DESC, o.order_id DESC LIMIT 1'
    );
    $orderQuery->execute([$restaurantId, $tableId, $activeSession['created_at']]);
    $order = $orderQuery->fetch();
    if ($order) {
        $order['total'] = (float)$order['total'];
        $order['paid'] = $order['paymentStatus'] === 'pagado';
    }
    apiResponse([
        'active' => true,
        'expiresAt' => $activeSession['expires_at'],
        'order' => $order ?: null,
    ]);
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    apiFailure($error);
}
