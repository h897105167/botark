import { afterEach, expect, it, vi } from 'vitest'
import { notificationAvatar } from './notificationAvatar'

afterEach(() => vi.unstubAllGlobals())

it('crops the source portrait at high quality and encodes a lossless toast image', async () => {
  const bitmap = { width: 960, height: 720, close: vi.fn() }
  const context = { drawImage: vi.fn(), imageSmoothingQuality: 'low' }
  const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: vi.fn(() => 'png') }
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
  vi.stubGlobal('document', { createElement: () => canvas })
  expect(await notificationAvatar('data:image/webp;base64,AAAA')).toBe('png')
  expect(context.drawImage).toHaveBeenCalledWith(bitmap, 120, 0, 720, 720, 0, 0, 256, 256)
  expect(context.imageSmoothingQuality).toBe('high')
  expect(canvas.toDataURL).toHaveBeenCalledWith('image/png')
  expect(bitmap.close).toHaveBeenCalledOnce()
})

it('ignores external images and handles broken portraits', async () => {
  expect(await notificationAvatar('https://example.org/avatar.png')).toBeUndefined()
  expect(await notificationAvatar('data:image/png;base64,!')).toBeUndefined()
})
