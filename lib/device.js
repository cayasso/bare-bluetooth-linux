const EventEmitter = require('bare-events')
const binding = require('../binding')

const L2CAPChannel = require('./channel')
const constants = require('./constants')
const errors = require('./errors')
const { checkInteger, checkRecord, checkString } = require('./check')

const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
const ALREADY_CONNECTED = 'org.bluez.Error.AlreadyConnected'
const UNUSED_PSM = 0x00ff

module.exports = exports = class Device extends EventEmitter {
  constructor(adapter, path, address, addressType) {
    super()
    this._adapter = adapter
    this._path = path
    this._address = address
    this._addressType = addressType
    this._services = new Map()
    this._waiting = new Set()
  }

  get services() {
    return this._services
  }

  get path() {
    return this._path
  }

  get address() {
    return this._address
  }

  get addressType() {
    if (this._adapter._destroyed) return
    if (this._addressType) return this._addressType
    return binding.deviceGetAddressType(this._adapter._handle, this._path)
  }

  get name() {
    if (this._adapter._destroyed) return
    return binding.deviceGetName(this._adapter._handle, this._path)
  }

  get preferredBearer() {
    if (this._adapter._destroyed) return
    return binding.deviceGetPreferredBearer(this._adapter._handle, this._path)
  }

  set preferredBearer(val) {
    if (this._adapter._destroyed) return
    binding.deviceSetPreferredBearer(this._adapter._handle, this._path, val)
  }

  get rssi() {
    if (this._adapter._destroyed) return
    return binding.deviceGetRSSI(this._adapter._handle, this._path)
  }

  get paired() {
    if (this._adapter._destroyed) return
    return binding.deviceGetPaired(this._adapter._handle, this._path)
  }

  get connected() {
    if (this._adapter._destroyed) return
    return binding.deviceGetConnected(this._adapter._handle, this._path)
  }

  get servicesResolved() {
    if (this._adapter._destroyed) return
    return binding.deviceGetServicesResolved(this._adapter._handle, this._path)
  }

  get uuids() {
    if (this._adapter._destroyed) return []
    return binding.deviceGetUUIDs(this._adapter._handle, this._path)
  }

  get manufacturerData() {
    if (this._adapter._destroyed) return {}
    const result = {}
    binding.deviceGetManufacturerData(this._adapter._handle, this._path, result)
    return result
  }

  get serviceData() {
    if (this._adapter._destroyed) return {}
    const result = {}
    binding.deviceGetServiceData(this._adapter._handle, this._path, result)
    return result
  }

  connect(opts = {}) {
    checkRecord(opts, 'opts')

    const { bearer } = opts
    if (bearer !== undefined) checkString(bearer, 'bearer', ['le', 'bredr'])

    if (this._adapter._destroyed) return Promise.reject(new Error('Adapter is destroyed'))
    return new Promise((resolve, reject) => {
      const fail = (err) => reject(errors.CONNECTION_FAILED(err.message, this.address))

      const onconnect = (err) => {
        if (!err || err.code === ALREADY_CONNECTED) {
          if (bearer === 'le') this._whenResolved(resolve, fail)
          else resolve()
        } else if (err.code !== UNKNOWN_METHOD) fail(err)
        else if (bearer === 'le') this._openLink(() => this._whenResolved(resolve, fail), fail)
        else reject(errors.BEARER_UNSUPPORTED(err.message))
      }

      if (bearer === undefined) binding.deviceConnect(this._adapter._handle, this._path, onconnect)
      else binding.deviceConnectBearer(this._adapter._handle, this._path, bearer, onconnect)
    })
  }

  // No one listens on the PSM: the peer refuses the channel, the LE link stays
  _openLink(resolve, reject) {
    binding.deviceOpenL2CAPChannel(
      this._adapter.address || '',
      this._address,
      this.addressType || 'public',
      UNUSED_PSM,
      undefined,
      (err, channelHandle) => {
        if (channelHandle) new L2CAPChannel(channelHandle).destroy()

        if (!err || err.code === 'ECONNREFUSED') resolve()
        else reject(err)
      }
    )
  }

  _whenResolved(resolve, reject) {
    if (this._adapter._destroyed) return reject(new Error('Adapter is destroyed'))
    if (this.servicesResolved) return resolve()

    const done = (err) => {
      this._waiting.delete(done)
      this.off('servicesResolved', onresolved)
      this.off('connected', onconnected)

      if (err) reject(err)
      else resolve()
    }

    const onresolved = (resolved) => {
      if (resolved) done(null)
    }

    const onconnected = (connected) => {
      if (!connected) done(new Error('Disconnected'))
    }

    this._waiting.add(done)
    this.on('servicesResolved', onresolved)
    this.on('connected', onconnected)
  }

  _ondestroy() {
    for (const done of this._waiting) done(new Error('Adapter is destroyed'))
  }

  disconnect() {
    if (this._adapter._destroyed) return Promise.reject(new Error('Adapter is destroyed'))
    return new Promise((resolve, reject) => {
      binding.deviceDisconnect(this._adapter._handle, this._path, (err) => {
        if (err) reject(errors.DISCONNECT(err.message, this.address))
        else resolve()
      })
    })
  }

  openL2CAPChannel(psm, opts = {}) {
    checkInteger(psm, 0, 0xffff, 'psm')
    checkRecord(opts, 'opts')

    const { security } = opts

    if (this._adapter._destroyed) return
    if (security !== undefined && !constants.isSecurity(security)) {
      queueMicrotask(() => {
        this.emit('error', errors.CHANNEL_FAILED('Unknown security level'))
      })
      return
    }

    // The kernel only honors client-side `security` once the peer is bonded,
    // otherwise it connects in the clear rather than failing
    if (security > constants.security.LOW && !this.paired) {
      queueMicrotask(() => {
        this.emit('error', errors.CHANNEL_FAILED('Security level requires a paired peer'))
      })
      return
    }
    // Failures fire the native callback synchronously; defer so open is
    // always asynchronous, like the success path
    binding.deviceOpenL2CAPChannel(
      this._adapter.address || '',
      this._address,
      this.addressType || 'public',
      psm,
      security,
      (err, channelHandle) => {
        queueMicrotask(() => {
          if (err) {
            this.emit('error', errors.CHANNEL_FAILED(err.message))
            return
          }

          if (!channelHandle) {
            this.emit('error', errors.CHANNEL_FAILED('Channel open failed'))
            return
          }

          this.emit('channelOpen', new L2CAPChannel(channelHandle))
        })
      }
    )
  }

  pair() {
    if (this._adapter._destroyed) return Promise.reject(new Error('Adapter is destroyed'))
    return new Promise((resolve, reject) => {
      binding.devicePair(this._adapter._handle, this._path, (err) => {
        if (err) reject(err)
        else resolve()
      })
    })
  }

  [Symbol.for('bare.inspect')]() {
    return {
      __proto__: { constructor: Device },
      path: this.path,
      address: this.address,
      name: this.name
    }
  }
}
