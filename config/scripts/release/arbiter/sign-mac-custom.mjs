import { createRequire } from 'node:module'

export function signMacCustom(options, { sign, retry }) {
  const identity = process.env.ORCA_MAC_CUSTOM_SIGN_IDENTITY?.trim()
  if (!identity) {
    throw new Error('Missing ORCA_MAC_CUSTOM_SIGN_IDENTITY for custom macOS signing')
  }
  const keychain = process.env.ORCA_MAC_SIGN_KEYCHAIN?.trim() || options.keychain
  const timestamp = process.env.ORCA_MAC_SIGN_TIMESTAMP?.trim() || undefined
  const optionsForFile = (filePath, context) => {
    const base = options.optionsForFile?.(filePath, context) ?? {}
    return timestamp ? { ...base, timestamp } : base
  }
  // A custom signer bypasses electron-builder's retry wrapper.
  return retry(
    () =>
      sign({
        ...options,
        identity,
        identityValidation: false,
        ...(keychain ? { keychain } : {}),
        optionsForFile,
        batchCodesignCalls: true
      }),
    {
      retries: 3,
      interval: 5000,
      backoff: 5000
    }
  )
}

export default async function sign(options) {
  const { sign: signApplication } = await import('@electron/osx-sign')
  const builderRequire = createRequire(createRequire(import.meta.url).resolve('electron-builder'))
  const require = createRequire(builderRequire.resolve('app-builder-lib'))
  const { retry } = require('builder-util')
  const started = performance.now()
  await signMacCustom(options, { sign: signApplication, retry })
  console.log(
    `[mac-sign-custom] batched signing completed in ${Math.round(performance.now() - started)}ms`
  )
}
