// Build the Windows toast image from the stored portrait, never a sidebar thumbnail.
export async function notificationAvatar(source: string): Promise<string | undefined> {
  if (source.length > 2_000_000 || !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(source)) return
  try {
    const bytes = Uint8Array.from(atob(source.slice(source.indexOf(',') + 1)), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes]))
    try {
      const side = Math.min(bitmap.width, bitmap.height)
      if (!side) return
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = Math.min(side, 256)
      const context = canvas.getContext('2d')
      if (!context) return
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
        side, side, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/png')
    } finally {
      bitmap.close()
    }
  } catch {
    return undefined
  }
}
