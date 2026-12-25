import { createContext } from 'react'

export type Theme = 'light' | 'dark'
export type ThemePreference = Theme | 'system'

export type ThemeContextValue = {
  theme: Theme
  preference: ThemePreference
  setTheme: (theme: Theme) => void
  useSystemTheme: () => void
}

export const ThemeContext = createContext<ThemeContextValue | null>(null)
