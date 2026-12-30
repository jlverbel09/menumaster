<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

function menuImportSources(): array
{
    return [
        'nazca' => [
            'name' => 'NAZCA',
            'url' => 'https://georkingweb.com/negocios/services/apis/generales/productos.php?accion=listProductos&id_negocio=7',
        ],
    ];
}

function menuImportRestaurantId(mixed $value): string
{
    $slug = strtolower(trim((string)$value));
    if (!preg_match('/^[a-z0-9-]{1,80}$/', $slug)) {
        apiResponse(['error' => 'El restaurante seleccionado no es válido.'], 400);
    }
    return $slug;
}

function fetchMenuImportProducts(string $url): array
{
    if (!function_exists('curl_init')) {
        apiResponse(['error' => 'El servidor no tiene habilitada la extensión cURL para consultar la API.'], 503);
    }

    $body = '';
    $curl = curl_init($url);
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => false,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT => 25,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
        CURLOPT_USERAGENT => 'MenuMasterSoft/1.0 menu-import',
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body): int {
            if (strlen($body) + strlen($chunk) > 2 * 1024 * 1024) {
                return 0;
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ]);
    $success = curl_exec($curl);
    $status = (int)curl_getinfo($curl, CURLINFO_HTTP_CODE);
    $curlError = curl_error($curl);
    $curlErrno = curl_errno($curl);
    curl_close($curl);

    if ($success === false) {
        if ($curlErrno === 23 && strlen($body) >= 2 * 1024 * 1024) {
            apiResponse(['error' => 'La respuesta de la API supera el límite permitido de 2 MB.'], 502);
        }
        error_log('Menu import API request failed: ' . $curlError);
        apiResponse(['error' => 'No se pudo consultar la API del restaurante. Inténtalo de nuevo más tarde.'], 502);
    }
    if ($status !== 200) {
        error_log('Menu import API returned HTTP ' . $status . '.');
        apiResponse(['error' => 'La API del restaurante respondió con un error HTTP ' . $status . '.'], 502);
    }

    try {
        $decoded = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        apiResponse(['error' => 'La API del restaurante no devolvió un JSON válido.'], 502);
    }
    if (!is_array($decoded) || !array_is_list($decoded) || count($decoded) === 0 || count($decoded) > 2000) {
        apiResponse(['error' => 'La API no devolvió una lista de productos válida.'], 502);
    }

    $products = [];
    $seenIds = [];
    foreach ($decoded as $index => $product) {
        if (!is_array($product)) {
            apiResponse(['error' => 'La API contiene un producto con formato no válido.'], 502);
        }
        $externalId = trim((string)($product['id'] ?? ''));
        $name = trim((string)($product['nombre'] ?? ''));
        $category = trim((string)($product['categoria'] ?? ''));
        $price = $product['precio'] ?? null;
        if (!preg_match('/^[0-9]{1,40}$/', $externalId) || isset($seenIds[$externalId])
            || $name === '' || strlen($name) > 160 || $category === '' || strlen($category) > 100
            || !is_numeric($price) || (float)$price < 0 || (float)$price > 99999999) {
            apiResponse(['error' => 'La API contiene un producto incompleto o repetido (registro ' . ($index + 1) . '). No se importó nada.'], 502);
        }
        $seenIds[$externalId] = true;
        $imageUrl = apiImageUrl($product['img_url'] ?? null);
        $products[] = [
            'key' => 'api-nazca-' . $externalId,
            'name' => $name,
            'description' => trim((string)($product['descripcion'] ?? '')),
            'category' => ucwords(str_replace(['-', '_'], ' ', $category)),
            'price' => round((float)$price, 2),
            'imageUrl' => $imageUrl,
            'available' => strtoupper(trim((string)($product['estado'] ?? ''))) === 'A',
        ];
    }

    return $products;
}

function menuImportSummary(PDO $pdo, int $restaurantId, array $products): array
{
    $existingQuery = $pdo->prepare(
        'SELECT item_key FROM menu_items WHERE restaurant_id = ? AND item_key LIKE ?'
    );
    $existingQuery->execute([$restaurantId, 'api-nazca-%']);
    $existing = array_fill_keys($existingQuery->fetchAll(PDO::FETCH_COLUMN), true);
    $categories = [];
    $toUpdate = 0;
    $active = 0;
    foreach ($products as $product) {
        $categories[$product['category']] = true;
        if (isset($existing[$product['key']])) {
            $toUpdate++;
        }
        if ($product['available']) {
            $active++;
        }
    }

    return [
        'total' => count($products),
        'active' => $active,
        'categoryCount' => count($categories),
        'categories' => array_keys($categories),
        'willCreate' => count($products) - $toUpdate,
        'willUpdate' => $toUpdate,
        'samples' => array_map(static function (array $product): array {
            return [
                'name' => $product['name'],
                'category' => $product['category'],
                'price' => $product['price'],
            ];
        }, array_slice($products, 0, 8)),
    ];
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    requireSharedStaffAuth();
    $restaurantSlug = menuImportRestaurantId($_GET['restaurantId'] ?? '');
    $sources = menuImportSources();
    apiResponse([
        'available' => isset($sources[$restaurantSlug]),
        'sourceName' => $sources[$restaurantSlug]['name'] ?? null,
    ]);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

requireSharedStaffAuth(true);
$input = apiInput();
$restaurantSlug = menuImportRestaurantId($input['restaurantId'] ?? '');
$action = $input['action'] ?? '';
if (!in_array($action, ['preview', 'import'], true)) {
    apiResponse(['error' => 'La operación de importación no es válida.'], 400);
}

$sources = menuImportSources();
if (!isset($sources[$restaurantSlug])) {
    apiResponse(['error' => 'Este restaurante no tiene una API de carta configurada.'], 404);
}

try {
    $pdo = databaseConnection();
    $restaurantQuery = $pdo->prepare('SELECT restaurant_id FROM restaurants WHERE slug = ?');
    $restaurantQuery->execute([$restaurantSlug]);
    $restaurantId = $restaurantQuery->fetchColumn();
    if ($restaurantId === false) {
        apiResponse(['error' => 'No existe ese restaurante.'], 404);
    }
    $restaurantId = (int)$restaurantId;
    $products = fetchMenuImportProducts($sources[$restaurantSlug]['url']);

    if ($action === 'preview') {
        apiResponse([
            'sourceName' => $sources[$restaurantSlug]['name'],
            'preview' => menuImportSummary($pdo, $restaurantId, $products),
        ]);
    }

    $pdo->beginTransaction();
    $categoryQuery = $pdo->prepare(
        'SELECT category_id, name FROM menu_categories WHERE restaurant_id = ?'
    );
    $categoryQuery->execute([$restaurantId]);
    $categoryIds = [];
    foreach ($categoryQuery->fetchAll() as $category) {
        $categoryIds[strtolower((string)$category['name'])] = (int)$category['category_id'];
    }
    $nextCategoryOrderQuery = $pdo->prepare(
        'SELECT COALESCE(MAX(sort_order) + 1, 0) FROM menu_categories WHERE restaurant_id = ?'
    );
    $nextCategoryOrderQuery->execute([$restaurantId]);
    $nextCategoryOrder = (int)$nextCategoryOrderQuery->fetchColumn();
    $insertCategory = $pdo->prepare(
        'INSERT INTO menu_categories (restaurant_id, name, sort_order, is_active) VALUES (?, ?, ?, 1)'
    );
    $activateCategory = $pdo->prepare(
        'UPDATE menu_categories SET is_active = 1 WHERE restaurant_id = ? AND category_id = ?'
    );
    $insertItem = $pdo->prepare(
        'INSERT INTO menu_items
         (restaurant_id, category_id, item_key, name, description, price, color, icon, image_url, is_available, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $updateItem = $pdo->prepare(
        'UPDATE menu_items
         SET category_id = ?, name = ?, description = ?, price = ?, image_url = ?, is_available = ?
         WHERE restaurant_id = ? AND item_key = ?'
    );
    $findItem = $pdo->prepare(
        'SELECT menu_item_id FROM menu_items WHERE restaurant_id = ? AND item_key = ?'
    );
    $nextItemOrderQuery = $pdo->prepare(
        'SELECT COALESCE(MAX(sort_order) + 1, 0) FROM menu_items WHERE restaurant_id = ?'
    );
    $nextItemOrderQuery->execute([$restaurantId]);
    $nextItemOrder = (int)$nextItemOrderQuery->fetchColumn();
    $created = 0;
    $updated = 0;

    foreach ($products as $product) {
        $categoryName = $product['category'];
        $categoryLookup = strtolower($categoryName);
        if (!isset($categoryIds[$categoryLookup])) {
            $insertCategory->execute([$restaurantId, $categoryName, $nextCategoryOrder++]);
            $categoryId = (int)$pdo->lastInsertId();
            $categoryIds[$categoryLookup] = $categoryId;
        } else {
            $categoryId = $categoryIds[$categoryLookup];
            $activateCategory->execute([$restaurantId, $categoryId]);
        }

        $findItem->execute([$restaurantId, $product['key']]);
        if ($findItem->fetchColumn() !== false) {
            $updateItem->execute([
                $categoryId, $product['name'], $product['description'], $product['price'],
                $product['imageUrl'], $product['available'] ? 1 : 0, $restaurantId, $product['key'],
            ]);
            $updated++;
        } else {
            $insertItem->execute([
                $restaurantId, $categoryId, $product['key'], $product['name'], $product['description'],
                $product['price'], '#4f46e5', 'circle', $product['imageUrl'],
                $product['available'] ? 1 : 0, $nextItemOrder++,
            ]);
            $created++;
        }
    }
    $pdo->commit();

    apiResponse([
        'sourceName' => $sources[$restaurantSlug]['name'],
        'total' => count($products),
        'active' => count(array_filter($products, static fn(array $product): bool => $product['available'])),
        'created' => $created,
        'updated' => $updated,
        'categoryCount' => count(array_unique(array_column($products, 'category'))),
    ]);
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    apiFailure($error);
}
