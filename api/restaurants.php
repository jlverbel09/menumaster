<?php
declare(strict_types=1);

require __DIR__ . '/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    apiResponse(['error' => 'Método no permitido.'], 405);
}

try {
    $pdo = databaseConnection();
    $staffAuthenticated = isStaffAuthenticated();
    $sharedStaffSession = $staffAuthenticated && isSharedStaffAuthenticated();
    $waiterStaffSession = $staffAuthenticated && isWaiterStaffAuthenticated();
    $restaurantRows = $pdo->query(
        'SELECT restaurant_id, slug, name, cuisine, tagline, opening_hours, currency,
                hero_image, hero_color, latitude, longitude, default_table_number
         FROM restaurants
         ORDER BY CASE WHEN slug = "kosta" THEN 0 ELSE 1 END, name'
    )->fetchAll();
    if ($waiterStaffSession) {
        $staffRestaurantId = (int)$_SESSION['staff_restaurant_id'];
        $restaurantRows = array_values(array_filter(
            $restaurantRows,
            static fn(array $restaurant): bool => (int)$restaurant['restaurant_id'] === $staffRestaurantId
        ));
    }

    $restaurants = [];
    foreach ($restaurantRows as $restaurant) {
        $restaurantId = (int)$restaurant['restaurant_id'];
        $slug = $restaurant['slug'];

        $categoryQuery = $pdo->prepare(
            'SELECT category_id, name FROM menu_categories
             WHERE restaurant_id = ? AND is_active = 1 ORDER BY sort_order, category_id'
        );
        $categoryQuery->execute([$restaurantId]);
        $categoryRows = $categoryQuery->fetchAll();
        $categoryNames = ['Todo'];
        $categoryById = [];
        foreach ($categoryRows as $category) {
            $categoryNames[] = $category['name'];
            $categoryById[(int)$category['category_id']] = $category['name'];
        }

        $menuQuery = $pdo->prepare(
            'SELECT mi.item_key AS id, mi.name, mi.description AS `desc`, mi.price,
                    mi.image_url AS imageUrl,
                    mc.name AS cat, mi.tag, mi.color, mi.icon, mi.is_available AS available
             FROM menu_items mi
             INNER JOIN menu_categories mc
               ON mc.restaurant_id = mi.restaurant_id AND mc.category_id = mi.category_id
             WHERE mi.restaurant_id = ? AND mc.is_active = 1
             ORDER BY mi.sort_order, mi.menu_item_id'
        );
        $menuQuery->execute([$restaurantId]);

        $tableQuery = $pdo->prepare(
            'SELECT rt.table_number AS id, rt.status AS state, rt.guest_count AS guests,
                    IF(rt.seated_at IS NULL, 0, TIMESTAMPDIFF(MINUTE, rt.seated_at, NOW())) AS minutesAgo,
                    EXISTS(
                      SELECT 1 FROM table_sessions ts
                      WHERE ts.restaurant_id = rt.restaurant_id AND ts.table_id = rt.table_id
                        AND ts.closed_at IS NULL AND ts.expires_at > NOW()
                    ) AS sessionActive
             FROM restaurant_tables rt WHERE rt.restaurant_id = ? ORDER BY rt.table_number'
        );
        $tableQuery->execute([$restaurantId]);
        $tableRows = $tableQuery->fetchAll();

        $staffColumns = 'staff_id, staff_key AS id, name, role_name AS role, zone, color, is_locked AS locked';
        if ($sharedStaffSession) {
            $staffColumns .= ', access_code_encrypted';
        }
        $staffQuery = $pdo->prepare(
            'SELECT ' . $staffColumns . '
             FROM restaurant_staff WHERE restaurant_id = ? AND is_active = 1 ORDER BY staff_id'
        );
        $staffQuery->execute([$restaurantId]);
        $staffRows = $staffQuery->fetchAll();
        $permissionQuery = $pdo->prepare(
            'SELECT permission_code, is_allowed FROM staff_permissions WHERE staff_id = ?'
        );
        $staff = [];
        foreach ($staffRows as $person) {
            if ($waiterStaffSession && (int)$person['staff_id'] !== (int)$_SESSION['staff_id']) {
                continue;
            }
            $permissionQuery->execute([(int)$person['staff_id']]);
            $permissions = ['pedidos' => false, 'cobrar' => false, 'carta' => false];
            foreach ($permissionQuery->fetchAll() as $permission) {
                $permissions[$permission['permission_code']] = (bool)$permission['is_allowed'];
            }
            $staffPerson = [
                'id' => $person['id'],
                'name' => $person['name'],
                'role' => $person['role'],
                'zone' => $person['zone'],
                'color' => $person['color'],
                'locked' => (bool)$person['locked'],
                'perms' => $permissions,
            ];
            if ($sharedStaffSession && !empty($person['access_code_encrypted'])) {
                $staffPerson['accessCode'] = decryptStaffAccessCode($person['access_code_encrypted']);
            }
            $staff[] = $staffPerson;
        }

        $waiterQuery = $pdo->prepare(
            'SELECT staff_key FROM restaurant_staff
             WHERE restaurant_id = ? AND is_active = 1 AND is_primary_waiter = 1 LIMIT 1'
        );
        $waiterQuery->execute([$restaurantId]);

        $orderQuery = $pdo->prepare(
            'SELECT order_id, order_number AS id, table_id, source, status, payment_status,
                    payment_timing AS paymentTiming,
                    COALESCE((
                      SELECT SUM(oi.quantity * oi.unit_price)
                      FROM order_items oi
                      WHERE oi.restaurant_id = restaurant_orders.restaurant_id
                        AND oi.order_id = restaurant_orders.order_id
                    ), 0) AS total,
                    note, TIMESTAMPDIFF(MINUTE, created_at, NOW()) AS minutesAgo
             FROM restaurant_orders
             WHERE restaurant_id = ? AND status <> "cancelado"
             ORDER BY created_at, order_id'
        );
        $orderQuery->execute([$restaurantId]);
        $orderRows = $orderQuery->fetchAll();
        $itemQuery = $pdo->prepare(
            'SELECT mi.item_key AS id, oi.quantity AS qty, oi.unit_price AS price
             FROM order_items oi
             INNER JOIN menu_items mi
               ON mi.restaurant_id = oi.restaurant_id AND mi.menu_item_id = oi.menu_item_id
             WHERE oi.restaurant_id = ? AND oi.order_id = ? ORDER BY oi.order_item_id'
        );
        $tableNumberQuery = $pdo->prepare(
            'SELECT table_number FROM restaurant_tables WHERE restaurant_id = ? AND table_id = ?'
        );
        $orders = [];
        foreach ($orderRows as $order) {
            $itemQuery->execute([$restaurantId, (int)$order['order_id']]);
            $tableNumberQuery->execute([$restaurantId, (int)$order['table_id']]);
            $orderItems = array_map(static function (array $item): array {
                $item['qty'] = (int)$item['qty'];
                $item['price'] = (float)$item['price'];
                return $item;
            }, $itemQuery->fetchAll());
            $orders[] = [
                'id' => $order['id'],
                'table' => (int)$tableNumberQuery->fetchColumn(),
                'items' => $orderItems,
                'status' => $order['status'],
                'total' => (float)$order['total'],
                'paymentTiming' => $order['paymentTiming'],
                'minutesAgo' => (int)$order['minutesAgo'],
                'note' => $order['note'],
                'paid' => $order['payment_status'] === 'pagado',
                'source' => $order['source'],
            ];
        }

        $paymentQuery = $pdo->prepare(
            'SELECT rt.table_number AS `table`, p.amount, p.method,
                    TIMESTAMPDIFF(MINUTE, p.paid_at, NOW()) AS minutesAgo
             FROM payments p
             INNER JOIN restaurant_tables rt
               ON rt.restaurant_id = p.restaurant_id AND rt.table_id = p.table_id
             WHERE p.restaurant_id = ? AND p.status = "completado" AND DATE(p.paid_at) = CURDATE()
             ORDER BY p.paid_at DESC, p.payment_id DESC'
        );
        $paymentQuery->execute([$restaurantId]);
        $payments = array_map(static function (array $payment): array {
            $labels = [
                'tarjeta_movil' => 'Tarjeta · móvil',
                'bizum_movil' => 'Bizum · móvil',
                'datafono' => 'Datáfono',
                'efectivo' => 'Efectivo',
                'otro' => 'Otro',
            ];
            return [
                'table' => (int)$payment['table'],
                'amount' => (float)$payment['amount'],
                'method' => $labels[$payment['method']] ?? 'Otro',
                'minutesAgo' => (int)$payment['minutesAgo'],
            ];
        }, $paymentQuery->fetchAll());

        $sales = array_sum(array_column($payments, 'amount'));
        $ordersTodayQuery = $pdo->prepare(
            'SELECT COUNT(*) FROM restaurant_orders
             WHERE restaurant_id = ? AND DATE(created_at) = CURDATE() AND status <> "cancelado"'
        );
        $ordersTodayQuery->execute([$restaurantId]);
        $methodSales = [];
        foreach ($payments as $payment) {
            $methodSales[$payment['method']] = ($methodSales[$payment['method']] ?? 0) + $payment['amount'];
        }
        $categorySales = array_fill_keys(array_slice($categoryNames, 1), 0);
        $categorySalesQuery = $pdo->prepare(
            'SELECT mc.name, SUM(pa.amount * (oi.quantity * oi.unit_price) / order_totals.total) AS sales
             FROM payment_order_allocations pa
             INNER JOIN payments p
               ON p.restaurant_id = pa.restaurant_id AND p.payment_id = pa.payment_id
             INNER JOIN order_items oi
               ON oi.restaurant_id = pa.restaurant_id AND oi.order_id = pa.order_id
             INNER JOIN menu_items mi
               ON mi.restaurant_id = oi.restaurant_id AND mi.menu_item_id = oi.menu_item_id
             INNER JOIN menu_categories mc
               ON mc.restaurant_id = mi.restaurant_id AND mc.category_id = mi.category_id
             INNER JOIN (
               SELECT restaurant_id, order_id, SUM(quantity * unit_price) AS total
               FROM order_items GROUP BY restaurant_id, order_id
             ) order_totals
               ON order_totals.restaurant_id = pa.restaurant_id AND order_totals.order_id = pa.order_id
             WHERE pa.restaurant_id = ? AND p.status = "completado" AND DATE(p.paid_at) = CURDATE()
             GROUP BY mc.name'
        );
        $categorySalesQuery->execute([$restaurantId]);
        foreach ($categorySalesQuery->fetchAll() as $categorySale) {
            $categorySales[$categorySale['name']] = (float)$categorySale['sales'];
        }
        $menu = array_map(static function (array $item): array {
            $item['price'] = (float)$item['price'];
            $item['available'] = (bool)$item['available'];
            return $item;
        }, $menuQuery->fetchAll());

        $restaurants[$slug] = [
            'id' => $slug,
            'name' => $restaurant['name'],
            'cuisine' => $restaurant['cuisine'],
            'tagline' => $restaurant['tagline'],
            'openingHours' => $restaurant['opening_hours'],
            'defaultTableId' => (int)$restaurant['default_table_number'],
            'tableCount' => count($tableRows),
            'currency' => $restaurant['currency'],
            'heroImage' => $restaurant['hero_image'] ?? '',
            'heroColor' => $restaurant['hero_color'],
            'latitude' => $restaurant['latitude'] === null ? null : (float)$restaurant['latitude'],
            'longitude' => $restaurant['longitude'] === null ? null : (float)$restaurant['longitude'],
            'categories' => $categoryNames,
            'menu' => $menu,
            'primaryWaiterId' => $waiterStaffSession
                ? (string)$_SESSION['staff_key']
                : ($waiterQuery->fetchColumn() ?: ''),
            'staff' => $staff,
            'demo' => [
                'sales' => $sales,
                'ordersToday' => (int)$ordersTodayQuery->fetchColumn(),
                'tablesFreed' => 0,
                'categorySales' => $categorySales,
                'methodSales' => $methodSales,
                'tables' => $tableRows,
                'orders' => $orders,
                'payments' => $payments,
                'activity' => [],
            ],
        ];
    }

    if (!$restaurants) {
        apiResponse(['error' => 'No hay restaurantes cargados en la base de datos.'], 503);
    }

    if (!$staffAuthenticated) {
        foreach ($restaurants as &$restaurantData) {
            unset($restaurantData['staff'], $restaurantData['primaryWaiterId']);
            $restaurantData['staff'] = [];
            $restaurantData['primaryWaiterId'] = '';
            $restaurantData['demo'] = [
                'sales' => 0,
                'ordersToday' => 0,
                'tablesFreed' => 0,
                'categorySales' => array_fill_keys(array_slice($restaurantData['categories'], 1), 0),
                'methodSales' => [],
                'tables' => array_map(static function (array $table): array {
                    return [
                        'id' => (int)$table['id'],
                        'state' => 'libre',
                        'guests' => 0,
                        'minutesAgo' => 0,
                        'sessionActive' => false,
                    ];
                }, $restaurantData['demo']['tables']),
                'orders' => [],
                'payments' => [],
                'activity' => [],
            ];
        }
        unset($restaurantData);
    }

    apiResponse([
        'publicBaseUrl' => publicBaseUrl(),
        'defaultRestaurantId' => isset($restaurants['kosta']) ? 'kosta' : array_key_first($restaurants),
        'restaurants' => $restaurants,
    ]);
} catch (Throwable $error) {
    apiFailure($error);
}
