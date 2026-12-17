const test = require('brittle')
const { spawnSync } = require('bare-subprocess')
const { Adapter, Advertisement, GattApplication, GattService, GattCharacteristic } = require('..')
const { vhci } = require('./helpers')

const SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
const CHARACTERISTIC = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'

// A discoverable dual-mode controller advertises without "BR/EDR Not
// Supported", and bluetoothd takes such a peer over BR/EDR when left to choose
function setDiscoverable(path, discoverable) {
  spawnSync('busctl', [
    'set-property',
    'org.bluez',
    path,
    'org.bluez.Adapter1',
    'Discoverable',
    'b',
    String(discoverable)
  ])
}

async function discoverDualMode(t) {
  const server = new Adapter({ path: vhci.a })
  const client = new Adapter({ path: vhci.b })

  server.powered = true
  client.powered = true

  const app = new GattApplication({ path: '/com/test/connect' })
  const service = new GattService({ uuid: SERVICE })
  service.addCharacteristic(new GattCharacteristic({ uuid: CHARACTERISTIC, flags: ['read'] }))
  app.addService(service)
  await server.registerApplication(app)

  setDiscoverable(vhci.a, true)

  const ad = new Advertisement({
    type: 'peripheral',
    localName: 'bare-vhci',
    serviceUUIDs: [SERVICE]
  })
  await server.registerAdvertisement(ad)

  client.setDiscoveryFilter({ transport: 'le' })
  await client.startDiscovery()
  let device = [...client.devices.values()].find((d) => d.address === server.address)
  if (!device) {
    device = await new Promise((resolve) => {
      const ondevice = (d) => {
        if (d.address !== server.address) return
        client.off('device', ondevice)
        client.off('deviceCached', ondevice)
        resolve(d)
      }
      client.on('device', ondevice)
      client.on('deviceCached', ondevice)
    })
  }
  await client.stopDiscovery()

  t.teardown(async () => {
    setDiscoverable(vhci.a, false)
    await device.disconnect().catch(() => {})
    client.destroy()
    server.destroy()
  })

  return device
}

// Service objects reach JS on their own signals, a moment after the resolution
async function hasService(device) {
  for (let i = 0; i < 40; i++) {
    if ([...device.services.values()].some((s) => s.uuid === SERVICE)) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}

test(
  'connect over the LE bearer reaches a dual-mode peer',
  { skip: !vhci, timeout: 30000 },
  async (t) => {
    const device = await discoverDualMode(t)

    await device.connect({ bearer: 'le' })

    t.ok(device.connected, 'connected')
    t.ok(device.servicesResolved, 'services resolved')
    t.ok(await hasService(device), 'GATT service reached, so the link is LE')
  }
)

test(
  'connect over the LE bearer resolves when it is already up',
  { skip: !vhci, timeout: 30000 },
  async (t) => {
    const device = await discoverDualMode(t)

    await device.connect({ bearer: 'le' })
    await device.connect({ bearer: 'le' })

    t.ok(device.connected, 'still connected')
    t.ok(await hasService(device), 'GATT service still there')
  }
)
