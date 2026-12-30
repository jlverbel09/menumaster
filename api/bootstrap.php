<?php
declare(strict_types=1);

function apiResponse(array $data, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function apiInput(): array
{
    try {
        $input = json_decode((string)file_get_contents('php://input'), true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        apiResponse(['error' => 'El cuerpo de la solicitud debe ser JSON válido en UTF-8.'], 400);
    }

    if (!is_array($input)) {
        apiResponse(['error' => 'El cuerpo de la solicitud no es válido.'], 400);
    }

    return $input;
}

function localApiConfig(): array
{
    static $config = null;
    if ($config !== null) {
        return $config;
    }

    $path = __DIR__ . '/config.local.php';
    $config = is_file($path) ? require $path : [];
    if (!is_array($config)) {
        throw new RuntimeException('api/config.local.php must return an array.');
    }

    return $config;
}

function publicBaseUrl(): string
{
    $configuredUrl = trim((string)(localApiConfig()['public_base_url'] ?? ''));
    if ($configuredUrl === '') {
        $configuredUrl = trim((string)(getenv('MENUMASTERSOFT_PUBLIC_URL') ?: ''));
    }
    if ($configuredUrl !== '') {
        $scheme = strtolower((string)parse_url($configuredUrl, PHP_URL_SCHEME));
        if (filter_var($configuredUrl, FILTER_VALIDATE_URL) === false
            || !in_array($scheme, ['http', 'https'], true)) {
            throw new RuntimeException('MENUMASTERSOFT_PUBLIC_URL must be a valid HTTP or HTTPS URL.');
        }
        return rtrim($configuredUrl, '/');
    }

    $scheme = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off' ? 'https' : 'http';
    return $scheme . '://' . ($_SERVER['HTTP_HOST'] ?? 'localhost');
}

function startStaffSession(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }

    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.use_trans_sid', '0');
    ini_set('session.gc_maxlifetime', '28800');
    session_name('menumaster_staff');
    session_set_cookie_params([
        'lifetime' => 0,
        'path' => '/',
        'secure' => !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off',
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
    session_start();
}

function isStaffAuthenticated(): bool
{
    startStaffSession();
    if (!isset($_SESSION['staff_expires_at']) || (int)$_SESSION['staff_expires_at'] < time()) {
        unset(
            $_SESSION['staff_expires_at'],
            $_SESSION['staff_csrf'],
            $_SESSION['staff_access_type'],
            $_SESSION['staff_id'],
            $_SESSION['staff_key'],
            $_SESSION['staff_restaurant_id'],
            $_SESSION['staff_name']
        );
        return false;
    }

    return true;
}

function requireStaffAuth(bool $requireCsrf = false): void
{
    if (!isStaffAuthenticated()) {
        apiResponse(['error' => 'Inicia sesión como personal para realizar esta operación.'], 401);
    }
    if (!$requireCsrf) {
        return;
    }

    $providedToken = (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    $sessionToken = (string)($_SESSION['staff_csrf'] ?? '');
    if ($providedToken === '' || $sessionToken === '' || !hash_equals($sessionToken, $providedToken)) {
        apiResponse(['error' => 'La sesión del personal ha caducado o no es válida. Inicia sesión de nuevo.'], 403);
    }
}

function staffAccessType(): string
{
    return isStaffAuthenticated() ? (string)($_SESSION['staff_access_type'] ?? 'shared') : 'none';
}

function isSharedStaffAuthenticated(): bool
{
    return isStaffAuthenticated() && staffAccessType() === 'shared';
}

function isWaiterStaffAuthenticated(?int $restaurantId = null): bool
{
    if (!isStaffAuthenticated() || staffAccessType() !== 'waiter') {
        return false;
    }

    return $restaurantId === null || (int)($_SESSION['staff_restaurant_id'] ?? 0) === $restaurantId;
}

function requireSharedStaffAuth(bool $requireCsrf = false): void
{
    requireStaffAuth($requireCsrf);
    if (!isSharedStaffAuthenticated()) {
        apiResponse(['error' => 'Esta operación requiere acceso de administrador.'], 403);
    }
}

function requireRestaurantStaffAccess(PDO $pdo, int $restaurantId, string $permissionCode): void
{
    requireStaffAuth(true);
    if (isSharedStaffAuthenticated()) {
        return;
    }
    if (!isWaiterStaffAuthenticated($restaurantId)) {
        apiResponse(['error' => 'La sesión no tiene acceso a este restaurante.'], 403);
    }

    $permissionQuery = $pdo->prepare(
        'SELECT is_allowed FROM staff_permissions WHERE staff_id = ? AND permission_code = ?'
    );
    $permissionQuery->execute([(int)$_SESSION['staff_id'], $permissionCode]);
    if (!(bool)$permissionQuery->fetchColumn()) {
        apiResponse(['error' => 'No tienes permiso para realizar esta operación.'], 403);
    }
}

function staffKeyHash(): ?string
{
    $hash = localApiConfig()['staff_key_hash'] ?? getenv('MENUMASTERSOFT_STAFF_KEY_HASH');
    return is_string($hash) && $hash !== '' ? $hash : null;
}

function tablePinDigest(string $pin): string
{
    $keyHash = staffKeyHash();
    if ($keyHash === null) {
        throw new RuntimeException('The staff key must be configured before opening table sessions.');
    }

    return hash_hmac('sha256', $pin, $keyHash);
}

function validTableSessionToken(PDO $pdo, int $restaurantId, int $tableId, mixed $token): bool
{
    if (!is_string($token) || !preg_match('/^[a-f0-9]{64}$/', $token)) {
        return false;
    }

    $query = $pdo->prepare(
        'SELECT 1
         FROM table_session_tokens tst
         INNER JOIN table_sessions ts ON ts.session_id = tst.session_id
         WHERE tst.token_hash = ? AND tst.expires_at > NOW()
           AND ts.restaurant_id = ? AND ts.table_id = ?
           AND ts.closed_at IS NULL AND ts.expires_at > NOW()
         LIMIT 1'
    );
    $query->execute([hash('sha256', $token), $restaurantId, $tableId]);
    return (bool)$query->fetchColumn();
}

function apiImageUrl(mixed $value): ?string
{
    if ($value === null) {
        return null;
    }

    if (!is_string($value)) {
        apiResponse(['error' => 'La URL de imagen no es válida.'], 400);
    }

    $url = trim($value);
    if ($url === '') {
        return null;
    }

    $scheme = strtolower((string)parse_url($url, PHP_URL_SCHEME));
    if ($url === '' || strlen($url) > 2048 || filter_var($url, FILTER_VALIDATE_URL) === false
        || !in_array($scheme, ['http', 'https'], true)) {
        apiResponse(['error' => 'La URL de imagen debe ser una dirección HTTP o HTTPS válida (máximo 2048 caracteres).'], 400);
    }

    return $url;
}

function databaseConnection(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $host = getenv('MENUMASTERSOFT_DB_HOST') ?: '127.0.0.1';
    $port = getenv('MENUMASTERSOFT_DB_PORT') ?: '3306';
    $name = getenv('MENUMASTERSOFT_DB_NAME') ?: 'menumastersoft';
    $user = getenv('MENUMASTERSOFT_DB_USER') ?: 'root';
    $password = getenv('MENUMASTERSOFT_DB_PASSWORD');
    $dsn = "mysql:host={$host};port={$port};dbname={$name};charset=utf8mb4";

    $pdo = new PDO($dsn, $user, $password === false ? '' : $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

    return $pdo;
}

function apiFailure(Throwable $error): never
{
    error_log((string)$error);
    apiResponse(['error' => 'No se pudo completar la solicitud. Revisa la conexión con la base de datos.'], 500);
}

require_once __DIR__ . '/staff-codes.php';
