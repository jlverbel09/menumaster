<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $authenticated = isStaffAuthenticated();
    $response = [
        'authenticated' => $authenticated,
        'csrfToken' => $authenticated ? ($_SESSION['staff_csrf'] ?? null) : null,
        'accessType' => $authenticated ? staffAccessType() : 'none',
    ];
    if ($authenticated && staffAccessType() === 'waiter') {
        $response['restaurantId'] = (string)$_SESSION['staff_slug'];
        $response['staffName'] = (string)$_SESSION['staff_name'];
    }
    if (!$authenticated && in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
        $visibleKey = localApiConfig()['staff_key_visible'] ?? null;
        if (is_string($visibleKey) && $visibleKey !== '') {
            $response['staffKeyVisible'] = $visibleKey;
        }
    }
    apiResponse($response);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

$input = apiInput();
$action = $input['action'] ?? '';
startStaffSession();

if ($action === 'login' || $action === 'login_waiter') {
    $waiterLogin = $action === 'login_waiter';
    $keyHash = $waiterLogin ? null : staffKeyHash();
    if (!$waiterLogin && $keyHash === null) {
        apiResponse(['error' => 'Falta configurar la clave compartida del personal en el servidor.'], 503);
    }

    $key = $waiterLogin ? ($input['code'] ?? null) : ($input['key'] ?? null);
    $restaurantSlug = strtolower(trim((string)($input['restaurantId'] ?? '')));
    if ($waiterLogin && !preg_match('/^[a-z0-9-]{1,80}$/', $restaurantSlug)) {
        apiResponse(['error' => 'Selecciona un restaurante válido para acceder.'], 400);
    }

    try {
        $pdo = databaseConnection();
        $ipHash = hash('sha256', (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
        $pdo->beginTransaction();
        $ensureAttempt = $pdo->prepare(
            'INSERT INTO staff_login_attempts (ip_hash, window_started_at)
             VALUES (?, NOW())
             ON DUPLICATE KEY UPDATE ip_hash = ip_hash'
        );
        $ensureAttempt->execute([$ipHash]);
        $attemptQuery = $pdo->prepare(
            'SELECT window_started_at, failed_attempts,
                    (blocked_until IS NOT NULL AND blocked_until > NOW()) AS is_blocked,
                    (window_started_at < DATE_SUB(NOW(), INTERVAL 10 MINUTE)) AS window_expired
             FROM staff_login_attempts
             WHERE ip_hash = ? FOR UPDATE'
        );
        $attemptQuery->execute([$ipHash]);
        $attempt = $attemptQuery->fetch();
        if ($attempt['is_blocked']) {
            $pdo->commit();
            apiResponse(['error' => 'Demasiados intentos. Espera 15 minutos antes de volver a probar.'], 429);
        }

        $employee = null;
        $validCredentials = false;
        if (is_string($key) && preg_match('/^[0-9]{6}$/', $key)) {
            if ($waiterLogin) {
                $employeeQuery = $pdo->prepare(
                    'SELECT rs.staff_id, rs.staff_key, rs.restaurant_id, rs.name, rs.role_name,
                            rs.access_code_hash, r.slug
                     FROM restaurant_staff rs
                     INNER JOIN restaurants r ON r.restaurant_id = rs.restaurant_id
                     WHERE r.slug = ? AND rs.is_active = 1 AND rs.access_code_digest = ?
                     LIMIT 1'
                );
                $employeeQuery->execute([$restaurantSlug, staffAccessCodeDigest($key)]);
                $employee = $employeeQuery->fetch();
                $validCredentials = $employee
                    && isWaiterRoleName((string)$employee['role_name'])
                    && is_string($employee['access_code_hash'])
                    && password_verify($key, $employee['access_code_hash']);
            } else {
                $validCredentials = password_verify($key, (string)$keyHash);
            }
        }

        if (!$validCredentials) {
            $windowExpired = (bool)$attempt['window_expired'];
            $failedAttempts = $windowExpired ? 1 : (int)$attempt['failed_attempts'] + 1;
            $failureUpdate = $pdo->prepare(
                'UPDATE staff_login_attempts
                 SET window_started_at = IF(? = 1, NOW(), window_started_at),
                     failed_attempts = ?,
                     blocked_until = IF(? >= 5, DATE_ADD(NOW(), INTERVAL 15 MINUTE), NULL)
                 WHERE ip_hash = ?'
            );
            $failureUpdate->execute([$windowExpired ? 1 : 0, $failedAttempts, $failedAttempts, $ipHash]);
            $pdo->commit();
            apiResponse([
                'error' => $failedAttempts >= 5
                    ? 'Demasiados intentos. Espera 15 minutos antes de volver a probar.'
                    : 'La clave del personal no es correcta.',
            ], $failedAttempts >= 5 ? 429 : 401);
        }

        $clearAttempt = $pdo->prepare('DELETE FROM staff_login_attempts WHERE ip_hash = ?');
        $clearAttempt->execute([$ipHash]);
        $pdo->commit();
    } catch (Throwable $error) {
        if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
            $pdo->rollBack();
        }
        apiFailure($error);
    }

    session_regenerate_id(true);
    $_SESSION['staff_expires_at'] = time() + 28800;
    $_SESSION['staff_csrf'] = bin2hex(random_bytes(32));
    if ($waiterLogin) {
        $_SESSION['staff_access_type'] = 'waiter';
        $_SESSION['staff_id'] = (int)$employee['staff_id'];
        $_SESSION['staff_key'] = (string)$employee['staff_key'];
        $_SESSION['staff_restaurant_id'] = (int)$employee['restaurant_id'];
        $_SESSION['staff_slug'] = (string)$employee['slug'];
        $_SESSION['staff_name'] = (string)$employee['name'];
        apiResponse([
            'authenticated' => true,
            'accessType' => 'waiter',
            'csrfToken' => $_SESSION['staff_csrf'],
            'restaurantId' => $_SESSION['staff_slug'],
            'staffName' => $_SESSION['staff_name'],
        ]);
    }

    $_SESSION['staff_access_type'] = 'shared';
    unset(
        $_SESSION['staff_id'],
        $_SESSION['staff_key'],
        $_SESSION['staff_restaurant_id'],
        $_SESSION['staff_slug'],
        $_SESSION['staff_name']
    );
    apiResponse([
        'authenticated' => true,
        'accessType' => 'shared',
        'csrfToken' => $_SESSION['staff_csrf'],
    ]);
}

if ($action === 'logout') {
    requireStaffAuth(true);
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $params = session_get_cookie_params();
        setcookie(session_name(), '', [
            'expires' => time() - 42000,
            'path' => $params['path'],
            'domain' => $params['domain'],
            'secure' => $params['secure'],
            'httponly' => $params['httponly'],
            'samesite' => 'Strict',
        ]);
    }
    session_destroy();
    apiResponse(['authenticated' => false]);
}

apiResponse(['error' => 'La acción de autenticación no es válida.'], 400);
