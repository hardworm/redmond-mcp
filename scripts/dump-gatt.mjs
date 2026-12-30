// Read-only GATT-дамп: какие сервисы/характеристики реально перечисляет устройство.
process.env.NOBLE_BINDINGS = 'dbus';
import noble from '@stoprocent/noble';

const MAC = process.argv[2] ?? 'EA:1A:DE:27:9C:02';

await new Promise((resolve, reject) => {
  if (noble.state === 'poweredOn') return resolve();
  const on = (s) => {
    noble.removeListener('stateChange', on);
    s === 'poweredOn' ? resolve() : reject(new Error(`adapter state ${s}`));
  };
  noble.on('stateChange', on);
  setTimeout(() => reject(new Error('adapter power timeout')), 8000);
});

const peripheral = await noble.connectAsync(MAC);
console.log(`connected: ${peripheral.id} mtu=${peripheral.mtu}`);

// Полное обнаружение без фильтра UUID
const services = await peripheral.discoverServicesAsync();
console.log(`services: ${services.length}`);
for (const s of services) {
  console.log(`  service ${s.uuid}${s.name ? ` (${s.name})` : ''} primary=${s.primary ?? '?'}`);
  try {
    for (const c of await s.discoverCharacteristicsAsync()) {
      console.log(
        `    char ${c.uuid}${c.name ? ` (${c.name})` : ''} properties=[${c.properties.join(',')}] handles=${c.handleValue}..${c.valueHandle ?? '?'}`,
      );
    }
  } catch (err) {
    console.log(`    characteristics discovery failed: ${err.message}`);
  }
}
await peripheral.disconnectAsync().catch(() => undefined);
console.log('done');
process.exit(0);
