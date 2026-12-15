const MORE_CONTRAST = 'minimail:more-contrast'

export const moreContrastOn = (): boolean => {
  try {
    return localStorage.getItem(MORE_CONTRAST) === '1'
  } catch {
    return false
  }
}

export const applyContrast = (on: boolean): void => {
  if (on) document.documentElement.dataset.contrast = 'more'
  else delete document.documentElement.dataset.contrast
}

export const setMoreContrast = (on: boolean): void => {
  try {
    localStorage.setItem(MORE_CONTRAST, on ? '1' : '0')
  } catch {
  }
  applyContrast(on)
}
