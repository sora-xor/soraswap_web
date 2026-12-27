export const approvalPublicKeyHex = '884b8857f4eaa1613c61504db34d4beaf346517a0e31de3cddd4d9b4201d9d0b';

// SDK AccountIdBytes.singleKey('ed25519', key) rendered with Taira's prefix 369.
// The account ID commits to the controller even when Torii has no key on record.
export const inspectedAccount = {
  account_id: 'testQｹvDﾍVaﾇ9qQﾅwｴMy57TEﾛﾔﾋﾕｽRbGﾌﾚﾂﾂﾘﾏWPSDﾌwｳﾄwPpﾂｽWｻwnｻy8tyﾘcdXG4F44',
  account_id_hex: '0x04013a4aa05fef07b7bef54fc77a2a20904180d1a4a4f66cf81b2182646ae2e7faa108aa94e5c68fbbe6dcc0875c36475eeb',
  kind: 'single_key',
  curve_id: 1,
  algorithm: 'ed25519',
  controller: { status: 'absent' }
} as const;
