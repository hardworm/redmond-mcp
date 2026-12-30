# Tasks: add-skykettle-ble-mcp

## 1. Каркас проекта

- [x] 1.1 Инициализировать пакет `packages/skykettle-mcp`: TypeScript, Node ≥ 20,
      `@modelcontextprotocol/sdk`, `@stoprocent/noble`, vitest, eslint, tsup-сборка
- [x] 1.2 Настроить stdio-входную точку сервера (закон «stdio занят — логи только в stderr»)
- [x] 1.3 Добавить `README.md`: установка, подготовка Ubuntu 26.04 (BlueZ),
      конфигурация OpenCode (`opencode.json` + `opencode mcp add`), пример как у
      redmine-mcp-server
- [x] 1.4 Настроить CI-заглушку (lint + unit-тесты) для пакета

## 2. Протокольный слой

- [x] 2.1 Кодек кадров: сборка `[0x55, packageId, commandId, payload..., 0xAA]`,
      парсинг входящих байтов из notify-потока (буферизация по границам 0x55/0xAA),
      инкремент packageId `((id+1)%256)`
- [x] 2.2 Типы полей payload: FieldNumber (LE), FieldNumberArray, FieldBoolean,
      FieldFloat — encode/decode с юнит-тестами на фикстурах из дизайн-дока
- [x] 2.3 TransactionManager: очередь «одна команда за раз», сопоставление ответа
      по первым 3 байтам (packageId+commandId), таймаут 3 с (настраиваемый),
      1 ретрай, очистка очереди при ошибке
- [x] 2.4 Auth-команда (commandId 0xFF, 8-байтовый pairToken): генерация токена,
      загрузка фиксированного токена из env/state-файла, повторная аутентификация
      после реконнекта
- [x] 2.5 Юнит-тесты кодека и транзакций (включая «пакет без хвоста», «мусор в потоке»,
      «дубликат ответа»)

## 3. BLE-транспорт

- [x] 3.1 Обёртка над `@stoprocent/noble`: `startScan` с фильтром по NUS-сервису
      `6e400001-...` и/или подстроке имени, `stopScan`
- [x] 3.2 Подключение: connect → `discoverAllServicesAndCharacteristics` →
      проверка наличия NUS-сервиса → подписка на `6e400003-...` (notify) →
      запись в `6e400002-...` (write-with-response, fallback write-without-response);
      определить negotiated ATT MTU и реализовать фрагментацию кадров длиннее
      `mtu − 3` (проверить поведение на кадре > 20 байт, зафиксировать результат
      для task 3.4)
- [x] 3.3 Обработка обрывов (disconnect event): авто-reconnect до 3 попыток
      (backoff 1/2/4 с), переход в DISCONNECTED с понятной ошибкой
- [x] 3.4 Верификация протокола на реальном RK-G200S: снять GATT-обмен мобильным
      приложением (adb logcat / sniffer) или экспериментально подтвердить
      commandId и payload команд Start/Stop/SetTemperature; зафиксировать таблицу
      commandId в `command-map/rk-g200s.json`
      (выполнено 2026-12-31 на реальном чайнике EA:1A:DE:27:9C:02, прошивка 4.21:
      таблица и struct-ы взяты из клона skykettle-ha v2.8 + KomX ESPHome-Ready4Sky
      и подтверждены live: Auth→0x01 (сопряжение удержанием «+»), GET_VERSION→4.21,
      GET_STATUS расшифрован байт-в-байт, SET_MAIN_MODE(16B payload, кадр 20B =
      одна BLE-запись при MTU 23)+TURN_ON → «Нагревает, целевая 80 °C», TURN_OFF →
      READY. Ключевые факты: мост игнорирует фрагментированные/long-write кадры;
      смена режима на включённом чайнике требует TURN_OFF→SET_MAIN_MODE→TURN_ON;
      после Auth шлём SYNC_TIME (0x6E); boilTimeRaw сохраняем из GET_STATUS.
      Доказательства: `scripts/verify-full.mjs` → «ФИНАЛЬНАЯ ВЕРИФИКАЦИЯ: OK»)
- [x] 3.5 Интеграционный smoke-тест на реальном адаптере (отметка в CI — manual)
      (выполнен 2026-12-30: `skykettle_scan` через stdio MCP на живом BlueZ D-Bus
      нашёл RK-G210S; `scripts/smoke-mcp.mjs`)

## 4. Доменный слой (KettleService)

- [x] 4.1 Маппинг состояний приложения: KETTLE_STATE (STANDBY/PROGRAM_EXECUTING/
      EMPTY/NOT_BASE/…) → статусы READY/ON/NOT_BASE/NOT_AVAILABLE
- [x] 4.2 Команды домена: startBoil (temperature/presetId), stop,
      setTemperature (35..100 °C, пресеты 100/90/85/80/75/70/35),
      setSound, setLight (палитры BOIL_LIGHT/NIGHT_LIGHT/DISCO)
- [x] 4.3 Кэш последнего состояния из уведомлений TX + опрос по требованию
- [x] 4.4 READ_ONLY-режим: блокировка мутирующих операций на уровне сервиса

## 5. MCP-сервер и инструменты

- [x] 5.1 Регистрация инструментов: `skykettle_scan`, `skykettle_connect`,
      `skykettle_disconnect`, `skykettle_status`, `skykettle_start_boil`,
      `skykettle_stop`, `skykettle_set_temperature`, `skykettle_set_sound`,
      `skykettle_set_light`, `skykettle_send_raw` (схемами Zod, описания на русском)
- [x] 5.2 Конфигурация из env: `SKYKETTLE_MAC`, `SKYKETTLE_NAME`,
      `SKYKETTLE_MCP_READ_ONLY`, `SKYKETTLE_MCP_TOOLS_ALLOW_PATTERN`,
      `SKYKETTLE_MCP_TOOLS_DENY_PATTERN`, `SKYKETTLE_MCP_PAIR_TOKEN`,
      `SKYKETTLE_MCP_TIMEOUT_MS`, `SKYKETTLE_MCP_ENABLE_RAW`,
      `SKYKETTLE_COMMAND_MAP_FILE` (фильтрация инструментов по образцу redmine-mcp-server)
- [x] 5.3 Автоматическое подключение при первом обращении к устройству
      (lazy connect по `SKYKETTLE_MAC`/`SKYKETTLE_NAME`)
- [x] 5.4 Форматирование ответов: JSON + человекочитаемое резюме статуса на русском
- [x] 5.5 Инструкции сервера (MCP instructions) для OpenCode: краткое описание
      домена и типовых сценариев («завари чай», «поставь 80 градусов»)

## 6. Интеграция с OpenCode и документация

- [x] 6.1 Пример `opencode.json` (local MCP-сервер `skykettle`, type `local`,
      command `npx -y @hardworm/skykettle-mcp`, environment с `SKYKETTLE_MAC`)
- [x] 6.2 Инструкция `opencode mcp add skykettle --env ... -- npx -y ...`
- [x] 6.3 Раздел README «Устранение неполадок»: BlueZ не найден, устройство не
      отвечает (таймауты), требуется pair, права D-Bus

## 7. Релиз

- [x] 7.1 Прогнать полный набор тестов, собрать пакет (tsup)
- [x] 7.2 Опубликовать `@hardworm/skykettle-mcp` в npm (или установить из
      локального пути через `command: ["node", "/path/to/dist/index.js"]`)
      (выполнено 2026-12-31: пакет `@hardworm/skykettle-mcp@0.1.0` опубликован
      (public, npmjs.com/@hardworm/skykettle-mcp); smoke: `npx -y
      @hardworm/skykettle-mcp` ставится из реестра и запускается. Публикация —
      granular-токеном с bypass 2FA; с января 2027 npm запрещает прямые
      публикации такими токенами → следующий релиз переводить на trusted
      publishing (GitHub Actions OIDC). Изначально задуманный scope
      @redmond-mcp не использован: организация на npm не создана)
- [x] 7.3 Финальная проверка в OpenCode: `/mcps` показывает skykettle connected,
      сценарий «завари чай» проходит end-to-end на реальном устройстве
      (выполнено 2026-12-31: сервер подключён в ~/.config/opencode/opencode.json
      (local stdio, node + абсолютный путь dist/index.js, SKYKETTLE_MAC); через
      MCP-инструменты сессии OpenCode: skykettle_status → READY (33 °C) →
      skykettle_start_boil preset=boil → «Кипячение запущено» → статус
      ON/кипячение 45 °C с ростом ~16 °C/мин → чайник вскипел, программа
      завершилась сама, финальный статус READY (87 °C, targetTemp=0).
      Подключение освобождено skykettle_disconnect)