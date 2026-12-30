# @redmond-mcp/skykettle-mcp

MCP-сервер (stdio) для управления чайниками **REDMOND SkyKettle** (RK-G200S и серия)
по Bluetooth LE из OpenCode и других MCP-клиентов. Паттерн подключения — как у
[onozaty/redmine-mcp-server](https://github.com/onozaty/redmine-mcp-server):
npm-пакет, stdio-транспорт, запуск через `npx`, конфигурация переменными окружения,
фильтрация инструментов allow/deny-паттернами.

Протокол разобран из официального приложения «Ready for Sky»: кадр
`[0x55, packageId, commandId, payload…, 0xAA]`, сервис Nordic UART
(`6e400001-…`), аутентификация `Auth` (commandId `0xFF`, 8-байтовый pairToken),
таймаут транзакции 3 с. Подробности — в `openspec/.../design.md` репозитория.

## Требования

- Ubuntu 26.04 (или другой Linux) с **BlueZ** (`bluetooth.service` активен);
- Node.js ≥ 20;
- BLE-адаптер (`bluetoothctl show` показывает контроллер, `Powered: yes`).

Подготовка системы:

```sh
sudo apt install bluez bluetooth
sudo systemctl enable --now bluetooth
bluetoothctl show   # должен показать контроллер с Powered: yes
```

Никаких `setcap`/root не требуется: используется backend BlueZ **D-Bus**
(пакет `dbus-next`, включается автоматически). Старый backend `hci-socket`
(требует `CAP_NET_RAW`/root) включается только явно:
`SKYKETTLE_MCP_NOBLE_BINDINGS=hci`.

## Установка

```sh
# вариант 1: опубликованный пакет
npx -y @redmond-mcp/skykettle-mcp

# вариант 2: из локального клонa репозитория
git clone <repo> && cd redmond-mcp && npm install && npm run build
# бинарник: packages/skykettle-mcp/dist/index.js
```

## Подключение к OpenCode

Через `opencode.json`:

```jsonc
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

Через CLI:

```sh
opencode mcp add skykettle --env SKYKETTLE_MAC=AA:BB:CC:DD:EE:FF -- \
  npx -y @redmond-mcp/skykettle-mcp
# после этого /mcps должен показать skykettle: connected
```

MAC можно не знать заранее: задайте `SKYKETTLE_NAME=SkyKettle` и/или вызовите
инструмент `skykettle_scan` — он находит чайники по сервису Nordic UART.

## Конфигурация (переменные окружения)

| Переменная | Обяз. | По умолчанию | Назначение |
|---|---|---|---|
| `SKYKETTLE_MAC` | да* | — | MAC устройства (`AA:BB:CC:DD:EE:FF`) |
| `SKYKETTLE_NAME` | да* | — | Подстрока имени для поиска/фильтра |
| `SKYKETTLE_MCP_READ_ONLY` | нет | `false` | Только просмотр (scan/connect/disconnect/status) |
| `SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN` | нет | — | regex: показывать только совпадающие инструменты |
| `SKYKETTLE_MCP_TOOLS_DENY_PATTERN` | нет | — | regex: скрыть совпадающие инструменты |
| `SKYKETTLE_MCP_PAIR_TOKEN` | нет | случайный | Фиксированный pairToken (16 hex-символов) |
| `SKYKETTLE_MCP_TIMEOUT_MS` | нет | `3000` | Таймаут BLE-транзакции |
| `SKYKETTLE_MCP_SCAN_TIMEOUT_MS` | нет | `7000` | Длительность сканирования |
| `SKYKETTLE_MCP_ENABLE_RAW` | нет | `false` | Включить `skykettle_send_raw` |
| `SKYKETTLE_COMMAND_MAP_FILE` | нет | встроенная | JSON с проверенными commandId (см. ниже) |
| `SKYKETTLE_MCP_STATE_FILE` | нет | `~/.config/skykettle-mcp/state.json` | Файл с pairToken/MAC |
| `SKYKETTLE_MCP_ATT_MTU` | нет | `23` | Ожидаемый ATT MTU (до получения из стека) |
| `SKYKETTLE_MCP_NOBLE_BINDINGS` | нет | `dbus` | Backend noble: `dbus` или `hci` |
| `SKYKETTLE_MCP_LOG_LEVEL` | нет | `info` | `debug`/`info`/`warn`/`error` (логи — в stderr) |

\* хотя бы одна из `SKYKETTLE_MAC` / `SKYKETTLE_NAME`.

## Инструменты

| Инструмент | Аргументы | Описание |
|---|---|---|
| `skykettle_scan` | `timeoutMs?` | Поиск чайников: `{mac, name, rssi}` |
| `skykettle_connect` | `mac?` | Подключение (discovery, подписка, Auth) |
| `skykettle_disconnect` | — | Отключение |
| `skykettle_status` | — | GET_STATUS: режим, температуры, isOn/кипячение + READY/ON/NOT_BASE/NOT_AVAILABLE |
| `skykettle_start_boil` | `temperature?`, `preset?` | Кипячение (без температуры) или нагрев до N °C |
| `skykettle_stop` | — | Выключить чайник (TURN_OFF) |
| `skykettle_set_temperature` | `celsius` (35–100) | Нагрев до целевой; пресеты 100/90/85/80/75/70/35 |
| `skykettle_set_sound` | `enabled` | Зуммер вкл/выкл |
| `skykettle_set_light` | `palette?`, `on?` | Подсветка BOIL_LIGHT/NIGHT_LIGHT/DISCO |
| `skykettle_send_raw` | `hex` | Произвольный кадр (для отладки; выключен по умолчанию) |

## Протокол: откуда взяты commandId

Числовые `commandId` и схемы payload приложение берёт из облачного CMS, в коде они
не захардкожены. Поэтому карта `command-map/rk-g200s.json` построена по
независимым reverse-engineering проектами протокола R4S (task 3.4):

- [ClusterM/skykettle-ha](https://github.com/ClusterM/skykettle-ha) — команды и struct-ы;
- [KomX/ESPHome-Ready4Sky](https://github.com/KomX/ESPHome-Ready4Sky) — тот же набор на C++;
- [habr.com/ru/articles/412583](https://habr.com/ru/articles/412583/) — общий разбор R4S.

Серия RK-G2xxS — тип `MODELS_4`: `GET_VERSION=0x01`, `TURN_ON=0x03`,
`TURN_OFF=0x04`, `SET_MAIN_MODE=0x05` (16-байтовый payload `BxBxxxxxxxxxxBxx`:
режим, целевая t, `0x80+минуты` подогрева), `GET_STATUS=0x06` (16-байтовый ответ),
`SET_LIGHT_SWITCH=0x37`, `SET_SOUND=0x3C`, `SYNC_TIME=0x6E`, `AUTH=0xFF`. Ответ
устройства — payload без заголовка; ack-байт: `0x01` = OK (кроме подсветки и
SYNC_TIME, где OK = `0x00`).

## Верификация на реальном устройстве (task 3.4, подтверждено)

Протокол подтверждён живым прогоном на RK-G200S (прошивка 4.21, MTU 23):
`Auth → 0x01`, `GET_VERSION → 4.21`, `GET_STATUS` расшифрован байт-в-байт,
`SET_MAIN_MODE + TURN_ON → «Нагревает, целевая 80 °C»`, `TURN_OFF → READY`
(`scripts/verify-full.mjs`, вывод «ФИНАЛЬНАЯ ВЕРИФИКАЦИЯ: OK»). Два ключевых
ограничения, выявленных на железе:

- **Кадр — одна BLE-запись.** Все кадры `≤ MTU−3` (20 байт при MTU 23). R4S-мост
  молча игнорирует фрагментированные записи и не поддерживает GATT long-write,
  поэтому `SET_MAIN_MODE` специально уложен в 16-байтовый payload, а `send_raw`
  отклоняет кадры длиннее лимита.
- **Смена режима на включённом чайнике** требует `TURN_OFF → SET_MAIN_MODE →
  TURN_ON` (порядок skykettle-ha); `boilTimeRaw` берётся из GET_STATUS, чтобы не
  сбрасывать пользовательскую коррекцию времени кипячения.

Любой `commandId` можно переопределить своим файлом
(`SKYKETTLE_COMMAND_MAP_FILE=/path/to/my-rk-g200s.json`):

```jsonc
{
  "model": "RK-G200S",
  "verified": true,
  "commands": {
    "stop": { "name": "TURN_OFF", "commandId": 4, "verified": true },
    "setSound": { "name": "SET_SOUND", "commandId": 60, "verified": true,
      "payloadFields": { "enabled": {"type":"bool"} } }
  }
}
```

Выравнивающие struct-поля описываются типом `"pad"` (кодируются нулями).

## Устранение неполадок

- **«BlueZ/адаптер не перешёл в poweredOn»** — `sudo systemctl start bluetooth`,
  `bluetoothctl power on`; в rfkill нет блокировок (`rfkill list`).
- **«noble dbus backend requires the "dbus-next" package»** — зависимости ставятся
  с пакетом; при сборке из исходников выполните `npm install` в корне репозитория.
- **Устройство не найдено сканом** — чайник должен быть включён и не занят
  смартфоном (BLE-соединение телефона не мешает подключению, но мешает
  повторное подключение, если чайник «держит» сессию). Имя вида
  `RK-G200S`/`SkyKettle-…` попадает в фильтр по имени.
- **Подключение отклоняется (pairing)** — для NUS-устройств обычно достаточно
  connect без pair; при D-Bus-ошибках проверьте `/etc/bluetooth/main.conf`
  (`ControllerMode=le`).
- **`le-connection-abort-by-local` / подключение рвётся сразу** — чайник занят
  приложением на телефоне: R4S-устройство держит одну BLE-сессию. Закройте
  приложение REDMOND; сервер сам повторяет подключение (3 попытки, как
  `establish_connection` в skykettle-ha).
- **«Команда не принята» (ack ≠ OK)** — проверьте карту команд и то, что чайник
  на подставке и с водой.
- **Кадры длиннее 20 байт**: запись фрагментируется по `MTU−3` с
  write-with-response; если чайник игнорирует фрагментированный кадр —
  ограничьте `send_raw` короткими кадрами до завершения task 3.4.

## Разработка

```sh
npm install
npm run build      # tsup → packages/skykettle-mcp/dist
npm run test       # vitest (61 тест: кодек, транзакции, auth, домен, фильтры)
npm run lint
node scripts/smoke-mcp.mjs          # E2E: запуск собранного сервера, tools/list
SMOKE_READ_ONLY=1 node scripts/smoke-mcp.mjs
```

BLE-интеграция (task 3.5) проверяется вручную на машине с адаптером: CI-джоба
запускает только unit-тесты.
