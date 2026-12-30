# Proposal: add-skykettle-ble-mcp

## Why

Чайник REDMOND SkyKettle RK-G200S управляется только мобильным приложением
«Ready for Sky» (ru.redmond.app). Пользователь хочет управлять чайником с десктопа
под Ubuntu 26.04 из OpenCode — то есть давать агенту инструменты «заварить чай»,
«поставить 80 °C», «какая температура сейчас».

Приложение общается с чайником по Bluetooth LE (NUS-профиль + проприетарный
кадровый протокол 0x55…0xAA). Протокол разобран по декомпилированному коду приложения
(см. `openspec/config.yaml` и `design.md`): транспорт, формат кадра, аутентификация
и доменная модель чайника подтверждены; таблица commandId для конкретной модели
загружается приложением из облачного CMS и подлежит верификации на реальном устройстве.

Аналог из экосистемы — https://github.com/onozaty/redmine-mcp-server: npm-пакет,
stdio-транспорт, запуск через npx, конфигурация переменными окружения,
фильтрация инструментов allow/deny-паттернами. Мы повторяем этот паттерн подключения
для OpenCode (local MCP-сервер в `opencode.json`).

## What Changes

- Создаётся новый npm-пакет `@redmond-mcp/skykettle-mcp` (TypeScript, Node.js ≥ 20) —
  MCP-сервер (Model Context Protocol, stdio) для управления чайниками SkyKettle по BLE.
- BLE-транспорт на `@stoprocent/noble` (актуальный форк noble) поверх BlueZ
  (D-Bus) на Ubuntu 26.04: сканирование, подключение, GATT-discovery,
  подписка на уведомления, запись команд.
- Протокольный слой: кодек кадров `[0x55, packageId, commandId, payload..., 0xAA]`,
  счётчик packageId, сопоставление ответов по (packageId, commandId),
  таймаут 3 с, ретраи; аутентификация Auth (commandId 0xFF, 8-байтовый pairToken).
- Команды чайника: статус, старт/стоп кипения, установка температуры/пресета,
  звук/зуммер, подсветка (палитры) — по подтверждённой доменной модели приложения
  (состояния STANDBY/PROGRAM_EXECUTING/…, программы BOIL/HEAT/BOIL_AND_HEAT/…,
  пресеты 100/90/85/80/75/70/35 °C). Точные commandId для RK-G200S выносятся в
  конфигурацию и верифицируются на устройстве (задача 3.4, 5.2).
- MCP-инструменты: `skykettle_scan`, `skykettle_connect`, `skykettle_disconnect`,
  `skykettle_status`, `skykettle_start_boil`, `skykettle_stop`,
  `skykettle_set_temperature`, `skykettle_set_sound`, `skykettle_set_light`,
  `skykettle_send_raw` (отключён по умолчанию).
- Конфигурация переменными окружения по образцу redmine-mcp-server:
  `SKYKETTLE_MAC` / `SKYKETTLE_NAME` (адрес устройства), `SKYKETTLE_MCP_READ_ONLY`,
  `SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN`, `SKYKETTLE_MCP_TOOLS_DENY_PATTERN`,
  `SKYKETTLE_MCP_PAIR_TOKEN` (фиксированный токен вместо случайного).
- Документация интеграции с OpenCode: `opencode.json` (`mcp.servers`, type `local`)
  и команда `opencode mcp add skykettle -- npx -y @redmond-mcp/skykettle-mcp`.
- Инструкции по подготовке Ubuntu 26.04 (BlueZ, членство в группе bluetooth,
  проверка `bluetoothctl`).

## Impact

- affected specs: `skykettle-ble` (новая capability — см. `specs/skykettle-ble/spec.md`)
- новый код: репозиторий `redmond-mcp` (пакет `packages/skykettle-mcp`), тесты
  (юнит-тесты кодека протокола, интеграционные тесты на реальном BLE-адаптере)
- зависимости: `@modelcontextprotocol/sdk`, `@stoprocent/noble`, TypeScript;
  системная зависимость Ubuntu 26.04: BlueZ (bluetooth.service)
- конфигурация OpenCode пользователя: добавляется local MCP-сервер `skykettle`
- риски: таблица commandId извлекается из облачного CMS приложения и может отличаться
  для разных прошивок RK-G200S; митигация — режим `skykettle_send_raw` для отладки,
  верификация на устройстве, конфигурируемость commandId через env/файл.

## Out of Scope

- Управление Wi-Fi-чайниками через облако Redmond (MQTT/HTTP API) — отдельная capability.
- Поддержка других устройств приложения (мультиварки, кофемашины, пылесосы).
- Docker-развёртывание MCP (BLE из контейнера требует `--net=host` и доступа к D-Bus;
  упоминается в README как ограничение, но не входит в tasks).
- OTA-обновление прошивки чайника.
- GUI/веб-интерфейс.