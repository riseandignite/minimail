const SINGLE_KEYS = 'minimail:single-keys'

export const singleKeysOn = (): boolean => {
  try {
    return localStorage.getItem(SINGLE_KEYS) !== '0'
  } catch {
    return true
  }
}

export const setSingleKeys = (on: boolean): void => {
  try {
    localStorage.setItem(SINGLE_KEYS, on ? '1' : '0')
  } catch {
  }
}

export const isCharacterKey = (key: string): boolean => [...key].length === 1

export const singleKeyAllowed = (key: string): boolean => !isCharacterKey(key) || singleKeysOn()
