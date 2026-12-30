# Design: BLE-протокол SkyKettle и архитектура MCP-сервера

## 1. Как приложение «Ready for Sky» работает с чайником по Bluetooth (результат анализа)

Источник: декомпилированный APK `Ready+for+Sky+REDMOND_1.25.1` 
(`src_mobile/resources/ru.redmond.app.apk`, Hermes-бандл `assets/index.android.bundle`,
раскодирован `hermes-dec` → `/tmp/opencode/skykettle/bundle.js`; Java-обвязка —
`src_mobile/sources/`).

### 1.1. Выбор канала управления

`KettleHomeScreen` выбирает коннектор по полю `device.protocol` из облака:

- `protocol === 'WIFI'` → `KettleWiFiConnector` (облако: MQTT/HTTP API);
- `device.isManagedByGateway` → `KettleGatewayConnector`;
- иначе → **`KettleConnector` — прямое BLE-подключение телефон ↔ чайник**.

RK-G200S — Bluetooth-only чайник (в списке серии приложения: `g200s → 'RK-G200S'`,
модуль 5888 `KettleSeriesEnum`), то есть управление идёт напрямую по BLE.

### 1.2. BLE-транспорт

Нативный модуль `BlePlx` (`com.bleplx.BlePlxModule`, обёртка react-native-ble-plx):
`startDeviceScan`, `connectToDevice`, `discoverAllServicesAndCharacteristicsForDevice`,
`readCharacteristic*`, `writeCharacteristic*`, `monitorCharacteristic*` (уведомления).
Разрешения Android: `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`, `ACCESS_FINE_LOCATION`.

BLE SDK-слой (модуль 4342): `createSDK {instance, scanner, state, connection}`,
`createBleConnection`, `useBleDevice`, `openConnect`/`closeConnect`.
Сканирование фильтрует устройства по MAC-адресу (на Android — `id` результата скана)
и по regex-сопоставлению имени; MAC берётся из карточки устройства в облаке.

### 1.3. Профиль и UUID (модуль 4395, константы подтверждены)

| Константа | Значение |
|---|---|
| `NORDIC_UART_SERVICE_UUID` | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` |
| `UART_RX_CHARACTERISTIC_UUID` (запись команд) | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` |
| `UART_TX_CHARACTERISTIC_UUID` (уведомления ответов) | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` |
| `PACKET_START` | `85` (0x55) |
| `PACKET_END` | `170` (0xAA) |

### 1.4. Формат кадра (модули 4403/4404, `createPacket`/`createPackagePayload`)

```
offset 0:  startByte   = 0x55
offset 1:  packageId   = счётчик кадров, инкремент (packageId + 1) % 256  (increaseByte)
offset 2:  commandId   = код команды (Auth = 0xFF = 255)
offset 3..N: payload   = поля схемы команды (см. 1.5)
offset N+1: endByte    = 0xAA
```

Контрольная сумма отсутствует; целостность обеспечивается границами 0x55/0xAA и
сопоставлением packageId. Все поля payload — беззнаковые целые/массивы байт
(в JSX-слое типы полей: `FieldBit`, `FieldBoolean`, `FieldFloat`, `FieldNumber`,
`FieldNumberArray`, `FieldString`; многобайтовые числа — little-endian,
`Buffer.readUintLE`).

### 1.5. Схемы полей и команд (модуль 4396 `protocolUtil`)

Поля: `startByte`, `packageId`, `commandId`, `success` (bool), `error` (bool),
`pairToken` (массив из 8 байт), `endByte`.

- `CommonResponse` = [startByte, packageId, commandId, success, error] — схема ответа
  на команду.
- `CommonErrorResponse` — аналогично, с флагом ошибки.
- `AuthCommand` = createCommand(commandId=255, payload=[pairToken:8 байт],
  response=CommonResponse).
- Типы полей задают смещения в кадре; общий префикс кадра всегда
  startByte@0, packageId@1, commandId@2 (подтверждается кодом разбора конфигурации,
  модуль ~1437100: `{'name': 'startByte', 'offset': 0, 'size': 1}`,
  `{'name': 'packageId', 'offset': 1, 'size': 1}`, `{'name': 'commandId', 'offset': 2, 'size': 1}`).

### 1.6. Транзакции (модуль 4396 `createService`)

- Очередь пакетов (`createPackageQueue`: enqueue/dequeue/peek/clear/isEmpty),
  один незавершённый запрос за раз.
- Таймаут ожидания ответа — **3000 мс** (`createTimeOut`).
- Сопоставление ответа запросу: `isValidPackage(req, resp)` сравнивает первые 3 байта
  обоих пакетов как uint24 LE (startByte+packageId+commandId).
- Подписка на `UART_TX` через `monitorCharacteristic`; отдельная «pair indication
  characteristic» для событий сопряжения.
- MTU: нативный слой приложения запрашивает расширенный ATT MTU
  (`requestMTU`/`requestMTUForDevice`, bundle.js:1379613, 1384562). Для кадров длиннее
  ATT payload это означает запись несколькими фрагментами в порядке возрастания
  offset с подтверждением write-with-response.
- **Верифицировано на устройстве (task 3.4, RK-G200S fw 4.21, MTU 23):** R4S
  BLE-UART мост НЕ принимает фрагментированные записи (кадр 21 байт, разбитый
  на 20+1, молча игнорируется) и не поддерживает GATT long-write
  (prepare/execute подвешивает BlueZ-запись). Все встроенные кадры MODELS_4
  умещаются в одну запись: максимум `MTU − 3` = 20 байт (SET_MAIN_MODE:
  3 заголовка + 16 payload + `0xAA`). Сервер пишет кадр одной записью;
  `send_raw` отклоняет кадры длиннее лимита.

### 1.7. Аутентификация (модули 4405, 4398–4400)

- `generatePairToken()` — 8 случайных байт (`Math.floor(Math.random()*256)`).
- После подключения клиент отправляет `AuthCommand({pairToken})` и ждёт `CommonResponse`.
- Альтернативный путь: `pairToken` берётся из облачной карточки устройства
  (ошибки «Error getting pairToken.», «Error getting device password.» — пароль
  устройства в base64). Для MCP-сервера достаточно локально сгенерированного токена
  (при первом подключении токен сохраняется в конфиг/state).

### 1.8. Доменная модель чайника (модуль 5887, подтверждено)

- `KETTLE_STATE_DEFAULT`: `STANDBY=0`, `FIRMWARE_UPDATE=1`, `PROGRAM_EXECUTING=2`,
  `EMPTY=3`, `NOT_BASE=4`, `PAIRING=5`, `USER_CONTROL=6`, `ERROR=255`.
- `WI_FI_KETTLE_STATE`: `IDLE=0`, `BOIL=1`, `HEAT=2`, `BOIL_AND_HEAT=3`.
- `KETTLE_PROGRAM_DEFAULT`: `BOIL=0`, `HEAT=1`, `BOIL_AND_HEAT=2`, `LIGHT=3`, `DISCO=4`.
- `KETTLE_PALETTE_ID_DEFAULT`: `BOIL_LIGHT=0`, `NIGHT_LIGHT=1`, `DISCO=200`.
- `BOIL_TIME_DEFAULT=128` (сек), `BOIL_TIME_WI_FI_DEFAULT=7` (мин).
- Пресеты температуры (°C): 100 «Кипячение», 90 «Чёрный чай», 85 «Чай улун»,
  80 «Зелёный чай», 75 «Жёлтый чай», 70 «Белый чай», 35 «Детское питание»,
  пользовательская температура.
- Статусы (модуль 5632): `READY` «Готов к работе», `ON` «Нагревает»,
  `NOT_BASE` «Снят с подставки», `NOT_AVAILABLE` «Недоступен»;
  маппинг: STANDBY→READY, PROGRAM_EXECUTING→ON, EMPTY→READY, NOT_BASE→NOT_BASE,
  остальное→NOT_AVAILABLE.
- Облачные команды Wi-Fi-моделей (справочно, для семантики): `postV1CommandsKettleStartBoil`,
  `postV1CommandsKettleStop`, `postV1CommandsKettleSetWarmTemperature`,
  `postV1CommandsKettleBuzzer`, `postV1CommandsKettleLight`; состояние:
  `{program, temperature, isBoiling, currentTemperature, isBlocked, isSound, state, boilingDuration}`.
- Имена BLE-команд в коде приложения: `Start`, `Stop`, `GetFullProgram`,
  `SetFullProgram`, `SetisSound`, `GetisSound`, `SetisBlocked`, `SetCurrentTime`,
  `SetisAroma`, `SetKettleWarmTemperature`, `GetPalettes`, `SetPalette`,
  `GetColorScheme`, `SetColorScheme`, `SavePalette`, `Get/SetNightLightChangeTime`.

### 1.9. Что осталось неизвестным (верифицировать на устройстве) — РАЗРЕШЕНО

Точные `commandId` и байты payload для команд чайника приложение не хранит в бандле:
таблица команд загружается из облачного CMS (`get-v1-devices-configuration`,
«Получение конфигурации девайса из CMS заказчика», модуль 4577
`createDeviceCommands`/`mapConfigToCommands`). Известно только: обёртка кадра,
NUS-UUID, Auth=0xFF, формат ответа и доменная семантика. Отсюда задачи верификации
(снифф GATT-обмена в приложении или эксперименты с `send_raw` на реальном чайнике)
и конфигурируемость commandId.

**Обновление (task 3.4 — РАЗРЕШЕНО И ПОДТВЕРЖДЕНО LIVE).** Таблица восстановлена по
RE-проектам протокола R4S и сверена с локальным клоном **ClusterM/skykettle-ha
v2.8** (`skykettle.py`, `kettle_connection.py`) и **KomX/ESPHome-Ready4Sky**
(`components/skykettle/skykettle.cpp`); живая проверка — RK-G200S
(mac EA:1A:DE:27:9C:02), прошивка 4.21, MTU 23.

Серия RK-G2xxS — тип `MODELS_4` (MODEL_TYPE в skykettle.py, источники —
KomX). Полная команда из skykettle.py v2.8: `GET_VERSION=0x01`, `TURN_ON=0x03`,
`TURN_OFF=0x04`, `SET_MAIN_MODE=0x05`, `GET_STATUS=0x06`, `GET/SET_AUTO_OFF_HOURS=0x30/0x39`,
`SET/GET_COLORS=0x32/0x33`, `SET_COLOR_INTERVAL=0x34`, `GET/SET_LIGHT_SWITCH=0x35/0x37`,
`COMMIT_SETTINGS=0x36`, `IMPULSE_COLOR=0x38`, `SET_SOUND=0x3C`, `GET_STATS1/2=0x47/0x50`,
`SET/GET_FRESH_WATER=0x51/0x52`, `SYNC_TIME=0x6E`, `GET_TIME=0x6F`,
`расписание 0x70/0x71/0x73/0x74`, `AUTH=0xFF`.

Ключевые форматы payload (struct python, `<` = LE):
- `SET_MAIN_MODE` — **16 байт** `pack("BxBxxxxxxxxxxBxx", mode, target, 0x80+boil)`:
  mode@0 (0=кипячение, 1=нагрев, 2=кипячение+нагрев, 3=подсветка, 4=disco),
  pad@1, целевая t°@2 (0 при кипячении; 100 кодируется mode=0), pads@3–12,
  `boilTimeRaw=0x80+минуты коррекции`@13, pads@14–15. Кадр = 20 байт — ровно
  одна BLE-запись при MTU 23; бо́льшие кадры мост теряет (см. §1.6) — это и была
  причина исходных таймаутов 0x05.
- `GET_STATUS` — 16 байт `unpack("<BxBx?BB??BxxxBxx")`: mode, pad, target, pad,
  sound, currentTemp, colorInterval, parental, isOn, errorCode, 3×pad,
  boilTimeRaw@13, 2×pad (распарсивание живого ответа совпало байт в байт).
- `SYNC_TIME` — `<ii` (unix-время, tz-смещение сек); ack `0x00`=OK.
- `SET_LIGHT_SWITCH` — `pack("BB?", type, type, on)`, ack `0x00`=OK;
  типы: 0=кипение, 1=ночник, 0xC8=синхронная (idle) подсветка.
- `SET_SOUND` — `pack("?", on)`, ack `0x01`.

Порядок операций (kettle_connection.py v2.8): подключение → subscribe RX →
`Auth` (ключ 8 байт хранится в чайнике; `0x00` = «не связан», режим сопряжения —
удержание «+») → `GET_VERSION` → `SYNC_TIME`; установка режима: если чайник
включён — `TURN_OFF` → пауза 0.2 с → `SET_MAIN_MODE` (boilTimeRaw сохраняется
из GET_STATUS) → `TURN_ON`; ответы с acc-семантикой выше; ответ сопоставляется
по `[0x55, packageId, commandId]`.

Live-доказательства (`scripts/verify-full.mjs`): Auth→0x01, GET_VERSION→«4.21»,
GET_STATUS декодируется по схеме (READY/ON, t°, colorInterval=30, boilTimeRaw=0x7b),
`set_temperature(80)` → чайник «Нагревает ... целевая 80 °C», `stop` → READY,
все инструменты отработали без единого ожидания-таймаута. Итог зафиксирован в
`command-map/rk-g200s.json` (verified: true).

## 2. Архитектура MCP-сервера

### 2.1. Выбор образа: redmine-mcp-server

Образец подключения (redmine-mcp-server): npm-пакет `@onozaty/redmine-mcp-server`,
stdio-транспорт, запуск `npx -y @onozaty/redmine-mcp-server`, конфигурация через
env (`REDMINE_URL`, `REDMINE_API_KEY`, `REDMINE_MCP_READ_ONLY`,
`REDMINE_MCP_TOOLS_ALLOW_PATTERN`/`DENY_PATTERN`), опциональный Docker-режим.

Наш аналог: пакет `@redmond-mcp/skykettle-mcp`, тот же паттерн:

```jsonc
// opencode.json (OpenCode V2, mcp.servers)
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "skykettle": {
        "type": "local",
        "command": ["npx", "-y", "@redmond-mcp/skykettle-mcp"],
        "environment": {
          "SKYKETTLE_MAC": "AA:BB:CC:DD:EE:FF",
          "SKYKETTLE_MCP_READ_ONLY": "false"
        }
      }
    }
  }
}
```

Эквивалент через CLI:

```sh
opencode mcp add skykettle --env SKYKETTLE_MAC=AA:BB:CC:DD:EE:FF -- \
  npx -y @redmond-mcp/skykettle-mcp
```

OpenCode запускает процесс по stdio и подключается как к обычному локальному MCP-серверу
(тот же механизм, что и для redmine-mcp-server в Claude Desktop/Code).

### 2.2. Стек

- Node.js ≥ 20, TypeScript, `@modelcontextprotocol/sdk` (stdio-транспорт).
- BLE: `@stoprocent/noble` (поддерживаемый форк noble) поверх BlueZ D-Bus API
  на Ubuntu 26.04 — используется backend `NOBLE_BINDINGS=dbus` (пакет `dbus-next`,
  не требует root/setcap; проверено на живом адаптере — скан находит устройства).
  Backend `hci-socket` (требует `CAP_NET_RAW`) оставлен как опция
  `SKYKETTLE_MCP_NOBLE_BINDINGS=hci`. Альтернатива — `noble` (не поддерживается),
  `bleno` не подходит (это периферия).
- Хранение состояния: в памяти процесса; опциональный state-файл
  (`~/.config/skykettle-mcp/state.json`) для сохранённого pairToken и MAC.

### 2.3. Слои

```
┌────────────────────────────────────────────────┐
│ MCP server (stdio)                             │
│  tools: scan/connect/disconnect/status/        │
│         start_boil/stop/set_temperature/       │
│         set_sound/set_light/send_raw           │
├────────────────────────────────────────────────┤
│ Domain service (KettleService)                 │
│  state machine, доменные команды, пресеты,     │
│  маппинг состояний → человекочитаемый статус   │
├────────────────────────────────────────────────┤
│ Protocol layer (KettleProtocol)                │
│  кодек кадров 0x55..0xAA, packageId,           │
│  Auth, TransactionManager (timeout 3s,         │
│  сопоставление по packageId+commandId, ретраи) │
├────────────────────────────────────────────────┤
│ BLE transport (NobleAdapter)                   │
│  scan (фильтр NUS/имени), connect, GATT        │
│  discovery, subscribe TX, write RX,            │
│  reconnect при обрыве                          │
└────────────────────────────────────────────────┘
```

### 2.4. Машина состояний подключения

```
IDLE → SCANNING → CONNECTING → DISCOVERING → SUBSCRIBING → AUTHENTICATING → READY
   ↑                                                                  │
   └──────────────── DISCONNECTED / ERROR (таймаут, обрыв) ←──────────┘
```

- `READY` — подписка на TX активна, Auth прошёл (или отключён), можно слать команды.
- При обрыве Link Loss — автоматический reconect (до 3 попыток, backoff 1/2/4 с),
  затем `DISCONNECTED` с понятной ошибкой в tool-ответе.
- Одна активная команда за раз (очередь, как в приложении): параллельные вызовы
  инструментов сериализуются.

### 2.5. Конфигурация (env, по образцу redmine-mcp-server)

| Переменная | Обяз. | Значение по умолчанию | Назначение |
|---|---|---|---|
| `SKYKETTLE_MAC` | да* | — | MAC устройства (или искать по имени) |
| `SKYKETTLE_NAME` | да* | — | Подстрока имени для поиска (альтернатива MAC) |
| `SKYKETTLE_MCP_READ_ONLY` | нет | `false` | Запрет команд изменения состояния (только scan/status) |
| `SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN` | нет | — | regex: только совпадающие инструменты |
| `SKYKETTLE_MCP_TOOLS_DENY_PATTERN` | нет | — | regex: скрыть совпадающие инструменты |
| `SKYKETTLE_MCP_PAIR_TOKEN` | нет | случайный | Фиксированный 8-байтовый pairToken (hex) |
| `SKYKETTLE_MCP_TIMEOUT_MS` | нет | `3000` | Таймаут транзакции |
| `SKYKETTLE_MCP_ENABLE_RAW` | нет | `false` | Включить `skykettle_send_raw` |
| `SKYKETTLE_COMMAND_MAP_FILE` | нет | встроенная | JSON-файл с таблицей commandId для модели |
| `SKYKETTLE_MCP_SCAN_TIMEOUT_MS` | нет | `7000` | Длительность сканирования |
| `SKYKETTLE_MCP_ATT_MTU` | нет | `23` | Ожидаемый ATT MTU до получения из стека |
| `SKYKETTLE_MCP_NOBLE_BINDINGS` | нет | `dbus` | Backend noble (`dbus`/`hci`) |
| `SKYKETTLE_MCP_STATE_FILE` | нет | `~/.config/skykettle-mcp/state.json` | Файл state |
| `SKYKETTLE_MCP_LOG_LEVEL` | нет | `info` | Уровень логов в stderr |

\* хотя бы одно из MAC/NAME обязательно.

### 2.6. Команды (MCP tools)

| Инструмент | Аргументы | Описание |
|---|---|---|
| `skykettle_scan` | `timeoutMs?` | Поиск устройств (фильтр NUS-сервиса/имени), список {mac, name, rssi} |
| `skykettle_connect` | `mac?` | Подключение к устройству (по MAC или из env), discovery+subscribe+auth |
| `skykettle_disconnect` | — | Отключение |
| `skykettle_status` | — | Текущее состояние: state, program, temperature, currentTemperature, isBoiling, isBlocked, isSound, booted status (READY/ON/NOT_BASE/NOT_AVAILABLE) |
| `skykettle_start_boil` | `temperature?`, `presetId?` | Старт кипения/программы (BOIL/HEAT/BOIL_AND_HEAT) |
| `skykettle_stop` | — | Останов программы |
| `skykettle_set_temperature` | `celsius` (35..100) | Установка целевой температуры/подогрева |
| `skykettle_set_sound` | `enabled` | Зуммер вкл/выкл |
| `skykettle_set_light` | `paletteId?`, `on?` | Подсветка (BOIL_LIGHT/NIGHT_LIGHT/DISCO) |
| `skykettle_send_raw` | `hex` | Отправка произвольного кадра (debug; выключен по умолчанию) |

Все tool-ответы — структурированный JSON + текстовое резюме на русском
(статус чайника в человекочитаемом виде, как в приложении).

### 2.7. Безопасность и надёжность

- `send_raw` выключен по умолчанию (защита от произвольной записи в GATT).
- `READ_ONLY` режим блокирует мутирующие инструменты (тот же паттерн, что
  `REDMINE_MCP_READ_ONLY`).
- Команды записи — только в RX-характеристику NUS-сервиса; иные сервисы не трогаем.
- Таймауты и ретраи по образцу приложения (3 с, 1 ретрай на таймаут).
- Размер одной записи в RX ограничен negotiated ATT MTU; при необходимости кадр
  фрагментируется (см. 1.6), `send_raw` отклоняет кадры сверх лимита до
  подтверждения фрагментации на устройстве (task 3.4).
- Логи в stderr (stdio занят протоколом MCP), уровень через `SKYKETTLE_MCP_LOG_LEVEL`.

### 2.8. Подготовка Ubuntu 26.04 (документация в README)

```sh
sudo apt install bluez bluetooth
sudo systemctl enable --now bluetooth
# пользователь в группе bluetooth (на большинстве систем D-Bus доступ и так разрешён)
bluetoothctl show            # проверка адаптера
# power on; scan on; pair — не требуется для GATT-подключения
```

Известные ограничения: BlueZ keystore может требовать pair для некоторых устройств;
для NUS-устройств обычно достаточно connect; при ошибках D-Bus — проверка
`/etc/bluetooth/main.conf` (ControllerMode, Experimental).

## 3. Альтернативы и отклонения

- **Python + bleak вместо Node+noble**: отклонено — образец redmine-mcp-server
  и экосистема OpenCode/npx ближе к Node; bleak тоже рабочий вариант (зафиксировать
  в design как fallback, если @stoprocent/noble окажется нестабильным на 26.04).
- **Docker**: отклонено для MVP (BLE требует host-режима и D-Bus); упомянуто в README.
- **Облачный путь (redmond.company API)**: отклонено — RK-G200S не имеет Wi-Fi,
  облачные команды к нему неприменимы; плюс требование пользователя — локальный BLE.
- **gatttool/hcitool вместо библиотеки**: отклонено — deprecated в BlueZ 5.x+,
  нет удобного async API.