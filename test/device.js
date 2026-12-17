const { test, hook } = require('brittle')
const { Adapter, Device } = require('..')
const { isCI, findDevice, onAnyDevice, withTimeout } = require('./helpers')

test('Device is exported', (t) => {
  t.is(typeof Device, 'function')
  t.is(Device.name, 'Device')
})

test('device has expected properties', { skip: isCI, timeout: 10000 }, async (t) => {
  using adapter = new Adapter()

  const device = await findDevice(adapter)

  t.ok(typeof device.address === 'string')
  t.ok(device.address.length > 0)
  t.ok(device.addressType === 'public' || device.addressType === 'random')
  t.ok(typeof device.path === 'string')
  t.ok(device.name === undefined || typeof device.name === 'string')
  t.ok(device.preferredBearer === undefined || typeof device.preferredBearer === 'string')
  t.ok(device.rssi === undefined || typeof device.rssi === 'number')
  t.ok(typeof device.paired === 'boolean')
  t.ok(typeof device.connected === 'boolean')
  t.ok(Array.isArray(device.uuids))
  t.ok(typeof device.manufacturerData === 'object')
  t.ok(typeof device.serviceData === 'object')
  t.ok(typeof device.servicesResolved === 'boolean')
})

test('device preferred bearer', { skip: isCI, timeout: 10000 }, async (t) => {
  using adapter = new Adapter()

  // BlueZ only exposes PreferredBearer on dual-mode devices, and only with
  // Experimental = true in main.conf, so give up rather than time out
  const found = new Promise((resolve) => {
    onAnyDevice(adapter, (device) => {
      if (device.preferredBearer !== undefined) resolve(device)
    })
    setTimeout(resolve, 5000, null)
  })

  await adapter.startDiscovery()

  const device = await found

  await adapter.stopDiscovery()

  if (!device) {
    t.pass('no device exposes PreferredBearer')
    return
  }

  device.preferredBearer = 'le'
  t.is(device.preferredBearer, 'le')

  device.preferredBearer = 'last-used'
  t.is(device.preferredBearer, 'last-used')
})

test('device emits rssi', { skip: isCI, timeout: 20000 }, async (t) => {
  using adapter = new Adapter()

  const found = new Promise((resolve) => {
    onAnyDevice(adapter, (device) => device.once('rssi', resolve))
  })

  await adapter.startDiscovery()

  const rssi = await found

  await adapter.stopDiscovery()

  t.is(typeof rssi, 'number', 'rssi: ' + rssi)
})

test('device connect', { skip: isCI, timeout: 60000 }, async (t) => {
  using adapter = new Adapter()

  const device = await findDevice(adapter)

  t.comment('device: ' + device.address + ' (' + (device.name || 'unnamed') + ')')

  try {
    await withTimeout(device.connect(), 30000)
  } catch (err) {
    t.comment('connect error: ' + err.message)
    t.pass('connect failed (device may not support it)')
    return
  }

  t.comment('connected: ' + device.connected)
  t.is(device.connected, true)

  try {
    await withTimeout(device.disconnect(), 30000)
    t.comment('disconnected: ' + device.connected)
  } catch (err) {
    t.comment('disconnect error: ' + err.message)
  }
})

test('device pair', { skip: isCI, timeout: 60000 }, async (t) => {
  using adapter = new Adapter()

  const device = await findDevice(adapter)

  t.comment('device: ' + device.address + ' (' + (device.name || 'unnamed') + ')')
  t.comment('paired before: ' + device.paired)

  try {
    await withTimeout(device.pair(), 30000)
    t.comment('paired after: ' + device.paired)
    t.is(device.paired, true)
  } catch (err) {
    t.comment('pair error: ' + err.message)
    t.pass('pair failed (device may not support it)')
  }
})

test('device properties after adapter destroy', { skip: isCI, timeout: 10000 }, async (t) => {
  const adapter = new Adapter()

  const device = await findDevice(adapter)
  adapter.destroy()

  t.is(device.name, undefined)
  t.is(device.rssi, undefined)
  t.is(device.paired, undefined)
  t.is(device.connected, undefined)
  t.ok(typeof device.address === 'string')
  t.ok(typeof device.path === 'string')
})

test('connect to an unknown device rejects with CONNECTION_FAILED', { skip: isCI }, async (t) => {
  using adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_00_00_00_00_00', '00:00:00:00:00:00')

  try {
    await device.connect()
    t.fail('connect resolved')
  } catch (err) {
    t.is(err.code, 'CONNECTION_FAILED')
    t.is(err.id, '00:00:00:00:00:00')
  }
})

test('disconnect from an unknown device rejects with DISCONNECT', { skip: isCI }, async (t) => {
  using adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_00_00_00_00_00', '00:00:00:00:00:00')

  try {
    await device.disconnect()
    t.fail('disconnect resolved')
  } catch (err) {
    t.is(err.code, 'DISCONNECT')
    t.is(err.id, '00:00:00:00:00:00')
  }
})

test('openL2CAPChannel validates its arguments', (t) => {
  using adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_11_22_33_44_55', '00:11:22:33:44:55')

  t.exception.all(() => device.openL2CAPChannel(0x10000), /psm must be from 0 to 65535/)
  t.exception.all(() => device.openL2CAPChannel('psm'), /psm must be an integer/)
  t.exception.all(() => device.openL2CAPChannel(null), /psm must be an integer/)
  t.exception.all(() => device.openL2CAPChannel(0x80, null), /opts must be an object/)
})

test('connect validates its arguments', (t) => {
  using adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_11_22_33_44_55', '00:11:22:33:44:55')

  t.exception.all(() => device.connect(null), /opts must be an object/)
  t.exception.all(() => device.connect({ bearer: 1 }), /bearer must be a string/)
  t.exception.all(() => device.connect({ bearer: 'ble' }), /bearer must be one of le, bredr/)
})

test('a wait for the services rejects when the adapter is destroyed', async (t) => {
  const adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_11_22_33_44_55', '00:11:22:33:44:55')
  adapter.devices.set(device.path, device)

  const waiting = new Promise((resolve, reject) => device._whenResolved(resolve, reject))
  adapter.destroy()

  await t.exception(waiting, /destroyed/)
})

test('device methods reject once the adapter is destroyed', { skip: isCI }, async (t) => {
  const adapter = new Adapter()
  const device = new Device(adapter, '/org/bluez/hci0/dev_00_00_00_00_00_00', '00:00:00:00:00:00')

  adapter.destroy()

  await t.exception(() => device.connect(), /destroyed/)
  await t.exception(() => device.disconnect(), /destroyed/)
  await t.exception(() => device.pair(), /destroyed/)
})

let eventAdapter
let eventDevice

function needsDevice(t) {
  if (!eventDevice) {
    t.pass('no device available')
    return false
  }
  return true
}

hook('setup', { skip: isCI, timeout: 60000 }, async (t) => {
  eventAdapter = new Adapter()

  eventDevice = await findDevice(eventAdapter)
})

test('connected event on connect', { skip: isCI, timeout: 60000 }, async (t) => {
  if (!needsDevice(t)) return

  const connected = new Promise((resolve) => {
    eventDevice.once('connected', resolve)
  })

  try {
    await withTimeout(eventDevice.connect(), 30000)
  } catch (err) {
    t.comment('connect error: ' + err.message)
    return t.pass('connect failed')
  }

  t.is(await withTimeout(connected, 10000), true)
})

test('connected event on disconnect', { skip: isCI, timeout: 60000 }, async (t) => {
  if (!needsDevice(t)) return
  if (!eventDevice.connected) return t.pass('device not connected')

  const disconnected = new Promise((resolve) => {
    eventDevice.once('connected', resolve)
  })

  await withTimeout(eventDevice.disconnect(), 30000)

  t.is(await withTimeout(disconnected, 10000), false)
})

hook('teardown', { skip: isCI }, async (t) => {
  if (eventDevice && eventDevice.connected) await withTimeout(eventDevice.disconnect(), 30000)
  if (eventAdapter) eventAdapter.destroy()
})

test('removeDevice forgets a discovered device', { skip: isCI, timeout: 30000 }, async (t) => {
  using adapter = new Adapter()

  await findDevice(adapter)

  // Never touch a bonded or live device: removing one would unpair real
  // hardware such as the keyboard this machine runs on
  const device = [...adapter.devices.values()].find((d) => !d.paired && !d.connected)

  if (!device) {
    t.pass('no disposable device in range')
    return
  }

  const path = device.path
  t.ok(adapter.devices.has(path), 'known before')

  await adapter.removeDevice(device)

  for (let i = 0; i < 20 && adapter.devices.has(path); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  t.absent(adapter.devices.has(path), 'forgotten: ' + path)
})

test('removeDevice rejects once the adapter is destroyed', { skip: isCI }, async (t) => {
  const adapter = new Adapter()
  adapter.destroy()

  await t.exception(() => adapter.removeDevice({ path: '/org/bluez/hci0/dev_00' }), /destroyed/)
})
