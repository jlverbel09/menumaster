<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

try {
    $input = apiInput();
    $restaurantSlug = strtolower(trim((string)($input['restaurantId'] ?? '')));
    $action = $input['action'] ?? '';
    if (!preg_match('/^[a-z0-9-]{1,80}$/', $restaurantSlug)
        || !in_array($action, [
            'request_bill', 'free_table', 'pay_table', 'set_price',
            'set_availability', 'set_image_url', 'set_staff_permission', 'add_menu_item', 'add_staff',
            'set_location',
        ], true)) {
        apiResponse(['error' => 'La acción o el restaurante no son válidos.'], 400);
    }
    $customerTableAction = in_array($action, ['request_bill', 'pay_table'], true)
        && isset($input['tableToken']);
    if (!$customerTableAction) {
        requireStaffAuth(true);
    }

    $pdo = databaseConnection();
    $restaurantQuery = $pdo->prepare('SELECT restaurant_id FROM restaurants WHERE slug = ?');
    $restaurantQuery->execute([$restaurantSlug]);
    $restaurantId = $restaurantQuery->fetchColumn();
    if ($restaurantId === false) {
        apiResponse(['error' => 'No existe ese restaurante.'], 404);
    }
    $restaurantId = (int)$restaurantId;
    if (!$customerTableAction) {
        if (isWaiterStaffAuthenticated()) {
            if (in_array($action, ['free_table', 'pay_table'], true)) {
                requireRestaurantStaffAccess($pdo, $restaurantId, 'cobrar');
            } elseif ($action === 'request_bill') {
                requireRestaurantStaffAccess($pdo, $restaurantId, 'pedidos');
            } else {
                requireSharedStaffAuth(true);
            }
        } else {
            requireSharedStaffAuth(true);
        }
    }
    $pdo->beginTransaction();
    $createdStaffKey = null;
    $createdStaffAccessCode = null;
    $updatedLocation = null;

    if (in_array($action, ['request_bill', 'free_table', 'pay_table'], true)) {
        $tableNumber = filter_var($input['tableNumber'] ?? null, FILTER_VALIDATE_INT);
        if ($tableNumber === false || $tableNumber < 1) {
            $pdo->rollBack();
            apiResponse(['error' => 'El número de mesa no es válido.'], 400);
        }

        $tableQuery = $pdo->prepare(
            'SELECT table_id, status FROM restaurant_tables
             WHERE restaurant_id = ? AND table_number = ? FOR UPDATE'
        );
        $tableQuery->execute([$restaurantId, $tableNumber]);
        $table = $tableQuery->fetch();
        if (!$table) {
            $pdo->rollBack();
            apiResponse(['error' => 'La mesa no existe en este restaurante.'], 404);
        }
        if ($customerTableAction
            && (!validTableSessionToken($pdo, $restaurantId, (int)$table['table_id'], $input['tableToken'])
                || !empty($input['releaseTable']))) {
            $pdo->rollBack();
            apiResponse(['error' => 'La sesión de esta mesa no autoriza esta operación.'], 403);
        }

        if ($action === 'request_bill') {
            $update = $pdo->prepare(
                'UPDATE restaurant_tables SET status = "cuenta", bill_requested_at = NOW()
                 WHERE restaurant_id = ? AND table_id = ?'
            );
            $update->execute([$restaurantId, (int)$table['table_id']]);
        } elseif ($action === 'free_table') {
            $update = $pdo->prepare(
                'UPDATE restaurant_tables
                 SET status = "libre", guest_count = 0, seated_at = NULL, bill_requested_at = NULL
                 WHERE restaurant_id = ? AND table_id = ?'
            );
            $update->execute([$restaurantId, (int)$table['table_id']]);
            $closeSession = $pdo->prepare(
                'UPDATE table_sessions SET closed_at = NOW()
                 WHERE restaurant_id = ? AND table_id = ? AND closed_at IS NULL'
            );
            $closeSession->execute([$restaurantId, (int)$table['table_id']]);
        } else {
            $methodMap = [
                'tarjeta' => 'tarjeta_movil',
                'bizum' => 'bizum_movil',
                'datafono' => 'datafono',
                'efectivo' => 'efectivo',
            ];
            $method = $methodMap[$input['paymentMethod'] ?? ''] ?? null;
            if ($method === null) {
                $pdo->rollBack();
                apiResponse(['error' => 'El método de pago no es válido.'], 400);
            }

            $orderQuery = $pdo->prepare(
                'SELECT order_id FROM restaurant_orders
                 WHERE restaurant_id = ? AND table_id = ?
                   AND payment_status <> "pagado" AND status <> "cancelado"
                 FOR UPDATE'
            );
            $orderQuery->execute([$restaurantId, (int)$table['table_id']]);
            $orderIds = array_map('intval', $orderQuery->fetchAll(PDO::FETCH_COLUMN));
            $orderTotalQuery = $pdo->prepare(
                'SELECT COALESCE(SUM(quantity * unit_price), 0)
                 FROM order_items WHERE restaurant_id = ? AND order_id = ?'
            );
            $amounts = [];
            $total = 0.0;
            foreach ($orderIds as $orderId) {
                $orderTotalQuery->execute([$restaurantId, $orderId]);
                $amount = (float)$orderTotalQuery->fetchColumn();
                if ($amount > 0) {
                    $amounts[$orderId] = $amount;
                    $total += $amount;
                }
            }
            $releaseTable = !empty($input['releaseTable']);
            if ($total <= 0 && !$releaseTable) {
                $pdo->rollBack();
                apiResponse(['error' => 'La mesa no tiene ningún pedido pendiente de cobro.'], 409);
            }

            if ($total > 0) {
                $paymentInsert = $pdo->prepare(
                    'INSERT INTO payments (restaurant_id, payment_key, table_id, amount, method)
                     VALUES (?, ?, ?, ?, ?)'
                );
                $paymentInsert->execute([
                    $restaurantId, 'table-' . bin2hex(random_bytes(8)),
                    (int)$table['table_id'], $total, $method,
                ]);
                $paymentId = (int)$pdo->lastInsertId();
                $allocationInsert = $pdo->prepare(
                    'INSERT INTO payment_order_allocations (restaurant_id, payment_id, order_id, amount)
                     VALUES (?, ?, ?, ?)'
                );
                $markPaid = $pdo->prepare(
                    'UPDATE restaurant_orders SET payment_status = "pagado" WHERE restaurant_id = ? AND order_id = ?'
                );
                foreach ($amounts as $orderId => $amount) {
                    $allocationInsert->execute([$restaurantId, $paymentId, $orderId, $amount]);
                    $markPaid->execute([$restaurantId, $orderId]);
                }
            }

            $update = $pdo->prepare(
                'UPDATE restaurant_tables
                 SET status = ?, guest_count = IF(? = "libre", 0, guest_count),
                     seated_at = IF(? = "libre", NULL, seated_at),
                     bill_requested_at = NULL
                 WHERE restaurant_id = ? AND table_id = ?'
            );
            $state = $releaseTable ? 'libre' : 'ocupada';
            $update->execute([$state, $state, $state, $restaurantId, (int)$table['table_id']]);
            if ($releaseTable) {
                $closeSession = $pdo->prepare(
                    'UPDATE table_sessions SET closed_at = NOW()
                     WHERE restaurant_id = ? AND table_id = ? AND closed_at IS NULL'
                );
                $closeSession->execute([$restaurantId, (int)$table['table_id']]);
            }
        }
    } elseif ($action === 'set_price' || $action === 'set_availability') {
        $itemKey = trim((string)($input['itemId'] ?? ''));
        if (!preg_match('/^[\p{L}\p{N}_-]{1,100}$/u', $itemKey)) {
            $pdo->rollBack();
            apiResponse(['error' => 'El identificador del plato no es válido.'], 400);
        }
        if ($action === 'set_price') {
            $price = filter_var($input['price'] ?? null, FILTER_VALIDATE_FLOAT);
            if ($price === false || $price < 0.5 || $price > 99999999) {
                $pdo->rollBack();
                apiResponse(['error' => 'El precio debe estar entre 0,50 y 99.999.999.'], 400);
            }
            $update = $pdo->prepare(
                'UPDATE menu_items SET price = ?
                 WHERE restaurant_id = ? AND item_key = ?'
            );
            $update->execute([round($price, 2), $restaurantId, $itemKey]);
        } else {
            if (!array_key_exists('available', $input) || !is_bool($input['available'])) {
                $pdo->rollBack();
                apiResponse(['error' => 'El estado de disponibilidad no es válido.'], 400);
            }
            $update = $pdo->prepare(
                'UPDATE menu_items SET is_available = ?
                 WHERE restaurant_id = ? AND item_key = ?'
            );
            $update->execute([$input['available'] ? 1 : 0, $restaurantId, $itemKey]);
        }
        if ($update->rowCount() === 0) {
            $exists = $pdo->prepare(
                'SELECT 1 FROM menu_items WHERE restaurant_id = ? AND item_key = ?'
            );
            $exists->execute([$restaurantId, $itemKey]);
            if (!$exists->fetchColumn()) {
                $pdo->rollBack();
                apiResponse(['error' => 'No existe ese plato en la carta.'], 404);
            }
        }
    } elseif ($action === 'set_image_url') {
        $itemKey = trim((string)($input['itemId'] ?? ''));
        if (!preg_match('/^[\p{L}\p{N}_-]{1,100}$/u', $itemKey)
            || !array_key_exists('imageUrl', $input)) {
            $pdo->rollBack();
            apiResponse(['error' => 'El plato o la URL de imagen no son válidos.'], 400);
        }

        $imageUrl = apiImageUrl($input['imageUrl']);
        $update = $pdo->prepare(
            'UPDATE menu_items SET image_url = ?
             WHERE restaurant_id = ? AND item_key = ?'
        );
        $update->execute([$imageUrl, $restaurantId, $itemKey]);
        if ($update->rowCount() === 0) {
            $exists = $pdo->prepare(
                'SELECT 1 FROM menu_items WHERE restaurant_id = ? AND item_key = ?'
            );
            $exists->execute([$restaurantId, $itemKey]);
            if (!$exists->fetchColumn()) {
                $pdo->rollBack();
                apiResponse(['error' => 'No existe ese plato en la carta.'], 404);
            }
        }
    } elseif ($action === 'set_location') {
        $latitude = $input['latitude'] ?? null;
        $longitude = $input['longitude'] ?? null;
        if (($latitude === null) !== ($longitude === null)) {
            $pdo->rollBack();
            apiResponse(['error' => 'Indica ambas coordenadas o deja los dos campos vacíos para quitar la ubicación.'], 400);
        }
        if ($latitude !== null) {
            if (!is_numeric($latitude) || !is_numeric($longitude)) {
                $pdo->rollBack();
                apiResponse(['error' => 'La latitud y la longitud deben ser números válidos.'], 400);
            }
            $latitude = (float)$latitude;
            $longitude = (float)$longitude;
            if (!is_finite($latitude) || !is_finite($longitude)
                || $latitude < -90 || $latitude > 90 || $longitude < -180 || $longitude > 180) {
                $pdo->rollBack();
                apiResponse(['error' => 'La latitud debe estar entre -90 y 90 y la longitud entre -180 y 180.'], 400);
            }
            $latitude = round($latitude, 7);
            $longitude = round($longitude, 7);
        }
        $locationUpdate = $pdo->prepare(
            'UPDATE restaurants SET latitude = ?, longitude = ? WHERE restaurant_id = ?'
        );
        $locationUpdate->execute([$latitude, $longitude, $restaurantId]);
        $updatedLocation = ['latitude' => $latitude, 'longitude' => $longitude];
    } elseif ($action === 'set_staff_permission') {
        $staffKey = trim((string)($input['staffId'] ?? ''));
        $permissionCode = $input['permission'] ?? '';
        if (!preg_match('/^[\p{L}\p{N}_-]{1,100}$/u', $staffKey)
            || !in_array($permissionCode, ['pedidos', 'cobrar', 'carta'], true)
            || !array_key_exists('allowed', $input) || !is_bool($input['allowed'])) {
            $pdo->rollBack();
            apiResponse(['error' => 'El permiso o el empleado no son válidos.'], 400);
        }

        $permissionUpdate = $pdo->prepare(
            'UPDATE staff_permissions sp
             INNER JOIN restaurant_staff rs ON rs.staff_id = sp.staff_id
             SET sp.is_allowed = ?
             WHERE rs.restaurant_id = ? AND rs.staff_key = ? AND sp.permission_code = ?'
        );
        $permissionUpdate->execute([
            $input['allowed'] ? 1 : 0, $restaurantId, $staffKey, $permissionCode,
        ]);
        if ($permissionUpdate->rowCount() === 0) {
            $permissionExists = $pdo->prepare(
                'SELECT 1
                 FROM restaurant_staff rs
                 INNER JOIN staff_permissions sp ON sp.staff_id = rs.staff_id
                 WHERE rs.restaurant_id = ? AND rs.staff_key = ? AND sp.permission_code = ?'
            );
            $permissionExists->execute([$restaurantId, $staffKey, $permissionCode]);
            if (!$permissionExists->fetchColumn()) {
                $pdo->rollBack();
                apiResponse(['error' => 'No existe ese empleado o permiso.'], 404);
            }
        }
    } elseif ($action === 'add_menu_item') {
        $name = trim((string)($input['name'] ?? ''));
        $description = trim((string)($input['description'] ?? ''));
        $categoryName = trim((string)($input['category'] ?? ''));
        $itemKey = trim((string)($input['itemId'] ?? ''));
        $price = filter_var($input['price'] ?? null, FILTER_VALIDATE_FLOAT);
        $imageUrl = apiImageUrl($input['imageUrl'] ?? null);
        if ($name === '' || strlen($name) > 160 || strlen($description) > 65535
            || $categoryName === '' || strlen($categoryName) > 100
            || !preg_match('/^[\p{L}\p{N}_-]{1,100}$/u', $itemKey)
            || $price === false || $price <= 0 || $price > 99999999) {
            $pdo->rollBack();
            apiResponse(['error' => 'Revisa el nombre, la categoría y el precio del plato.'], 400);
        }
        $categoryQuery = $pdo->prepare(
            'SELECT category_id FROM menu_categories
             WHERE restaurant_id = ? AND name = ? AND is_active = 1'
        );
        $categoryQuery->execute([$restaurantId, $categoryName]);
        $categoryId = $categoryQuery->fetchColumn();
        if ($categoryId === false) {
            $pdo->rollBack();
            apiResponse(['error' => 'La categoría seleccionada no existe.'], 404);
        }
        $sortQuery = $pdo->prepare(
            'SELECT COALESCE(MAX(sort_order) + 1, 0)
             FROM menu_items WHERE restaurant_id = ?'
        );
        $sortQuery->execute([$restaurantId]);
        $insert = $pdo->prepare(
            'INSERT INTO menu_items
             (restaurant_id, category_id, item_key, name, description, price, tag, color, icon, image_url, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $insert->execute([
            $restaurantId, (int)$categoryId, $itemKey, $name, $description, round($price, 2),
            trim((string)($input['tag'] ?? '')) ?: null,
            preg_match('/^#[0-9a-fA-F]{6}$/', (string)($input['color'] ?? '')) ? $input['color'] : '#4f46e5',
            preg_match('/^[a-z0-9_-]{1,50}$/', (string)($input['icon'] ?? '')) ? $input['icon'] : 'circle',
            $imageUrl, (int)$sortQuery->fetchColumn(),
        ]);
    } else {
        $name = trim((string)($input['name'] ?? ''));
        $role = trim((string)($input['role'] ?? ''));
        $zone = trim((string)($input['zone'] ?? 'Por asignar'));
        if ($name === '' || strlen($name) > 150 || $role === '' || strlen($role) > 80 || strlen($zone) > 150) {
            $pdo->rollBack();
            apiResponse(['error' => 'Revisa el nombre, el cargo y la zona del empleado.'], 400);
        }
        $staffKey = 'staff-' . bin2hex(random_bytes(6));
        $createdStaffKey = $staffKey;
        $accessCode = isWaiterRoleName($role) ? generateStaffAccessCode($pdo, $restaurantId) : null;
        $color = preg_match('/^#[0-9a-fA-F]{6}$/', (string)($input['color'] ?? ''))
            ? $input['color']
            : '#0e86a8';
        $insert = $pdo->prepare(
            'INSERT INTO restaurant_staff
             (restaurant_id, staff_key, name, role_name, zone, color,
              access_code_hash, access_code_encrypted, access_code_digest)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $insert->execute([
            $restaurantId, $staffKey, $name, $role, $zone, $color,
            $accessCode['hash'] ?? null, $accessCode['encrypted'] ?? null, $accessCode['digest'] ?? null,
        ]);
        $createdStaffAccessCode = $accessCode['code'] ?? null;
        $staffId = (int)$pdo->lastInsertId();
        $permission = $pdo->prepare(
            'INSERT INTO staff_permissions (staff_id, permission_code, is_allowed) VALUES (?, ?, ?)'
        );
        foreach (['pedidos' => 1, 'cobrar' => 0, 'carta' => 0] as $code => $allowed) {
            $permission->execute([$staffId, $code, $allowed]);
        }
    }

    $pdo->commit();
    $result = ['success' => true];
    if ($createdStaffKey !== null) {
        $result['staffId'] = $createdStaffKey;
    }
    if ($createdStaffAccessCode !== null) {
        $result['accessCode'] = $createdStaffAccessCode;
    }
    if ($updatedLocation !== null) {
        $result += $updatedLocation;
    }
    apiResponse($result);
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    apiFailure($error);
}
