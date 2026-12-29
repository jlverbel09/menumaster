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
