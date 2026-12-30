# REDMOND MCP

[![npm](https://img.shields.io/npm/v/@hardworm/skykettle-mcp)](https://www.npmjs.com/package/@hardworm/skykettle-mcp)
[![CI](https://img.shields.io/github/actions/workflow/status/hardworm/redmond-mcp/ci.yml?branch=main&label=CI)](https://github.com/hardworm/redmond-mcp/actions)

[Готовый MCP-сервер](packages/skykettle-mcp/README.md) для чайников **REDMOND SkyKettle**
(RK-G200S и серия) по Bluetooth LE — из OpenCode, Claude Desktop и других MCP-клиентов:

> «Завари чай» → чайник нагревает воду до 80 °C.

Протокол разобран из официального Android-приложения «Ready for Sky» (XAPK → jadx)
и подтверждён прогонами на живом RK-G200S (прошивка 4.21).

## Быстрый старт

```sh
npx -y @hardworm/skykettle-mcp
```

Подключение к OpenCode (`opencode.json`):

```jsonc
{
  "mcp": {
    "servers": {
      "skykettle": {
        "type": "local",
        "command": ["npx", "-y", "@hardworm/skykettle-mcp"],
        "environment": { "SKYKETTLE_MAC": "AA:BB:CC:DD:EE:FF" }
      }
    }
  }
}
```

Нужны Linux с BlueZ и Node.js ≥ 20. Полный набор инструментов
(`skykettle_scan/connect/status/start_boil/stop/…`), все переменные окружения,
карта команд и устранение неполадок — в README пакета:
**[packages/skykettle-mcp/README.md](packages/skykettle-mcp/README.md)**
(он же на [npm](https://www.npmjs.com/package/@hardworm/skykettle-mcp)).

## Протокол в двух абзацах

R4S-серия (тип `MODELS_4`): сервис Nordic UART, кадр `[0x55, packageId, commandId,
payload…, 0xAA]`, аутентификация `Auth(0xFF)` 8-байтовым pairToken, транзакции с
ответом устройства. Ключевые команды: `GET_VERSION 0x01`, `TURN_ON 0x03`,
`TURN_OFF 0x04`, `SET_MAIN_MODE 0x05` (16-байтовый payload), `GET_STATUS 0x06`,
`SET_LIGHT 0x37`, `SET_SOUND 0x3C`, `SYNC_TIME 0x6E`.

Два ограничения, выявленных на реальном железе:

- **кадр — одна BLE-запись** (≤ MTU−3 = 20 байт): R4S-мост игнорирует
  фрагментированные записи, поэтому `SET_MAIN_MODE` уложен в 16-байтовый payload;
- **смена режима на включённом чайнике** только через `TURN_OFF → SET_MAIN_MODE → TURN_ON`.

Числовые commandId приложение получает из облачного CMS, поэтому карта команд
собрана по независимым reverse-engineering проектам (см. [благодарности](#благодарности))
и сверена с живым устройством; переопределяется своим JSON-файлом
(`SKYKETTLE_COMMAND_MAP_FILE`).

## Структура репозитория

| Путь | Содержимое |
|---|---|
| [`packages/skykettle-mcp/`](packages/skykettle-mcp/) | MCP-сервер (TypeScript, stdio) — основной продукт, публикуется в npm |
| [`scripts/`](scripts/) | ручные скрипты: `verify-full.mjs` — полная верификация протокола на живом чайнике, `pair-live.mjs`, `dump-gatt.mjs`, `status.mjs`, `smoke-mcp.mjs` |
| [`openspec/`](openspec/) | спецификация проекта в формате [OpenSpec](https://github.com/Fission-AI/OpenSpec): proposal, design, спецификация и задачи `add-skykettle-ble-mcp` (реализованы полностью) |
| [`.github/workflows/`](.github/workflows/) | CI (lint/typecheck/test/build) и публикация в npm по тегу `v*` |

## Разработка

```sh
npm install
npm run build      # tsup → packages/skykettle-mcp/dist
npm run test       # vitest (70 тестов: кодек, транзакции, auth, домен, фильтры)
npm run lint
npm run smoke      # E2E собранного сервера: tools/list без BLE
```

CI устанавливает зависимости с `--ignore-scripts`: нативный install-скрипт
`@stoprocent/noble` (node-gyp@7) несовместим с Node 20+ на runner'ах, а тесты
мокируют BLE-адаптер — нативный код в CI не нужен. Интеграционные BLE-проверки
(`scripts/verify-full.mjs`) запускаются вручную на машине с адаптером.

## Релизы

```sh
npm version patch -w @hardworm/skykettle-mcp
git push --follow-tags   # тег v* → GitHub Actions → npm publish
```

## Благодарности

Протокол R4S сверялся с независимыми reverse-engineering проектами:

- [ClusterM/skykettle-ha](https://github.com/ClusterM/skykettle-ha) — команды и struct-ы;
- [KomX/ESPHome-Ready4Sky](https://github.com/KomX/ESPHome-Ready4Sky) — тот же набор на C++;
- [habr.com/ru/articles/412583](https://habr.com/ru/articles/412583/) — общий разбор R4S.

## Лицензия

[MIT](LICENSE)
