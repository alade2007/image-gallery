import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ThemeContext } from './ThemeContext'
import type { Theme, ThemePreference, ThemeContextValue } from './ThemeContext'

function readPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem('luma.gallery.theme')
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  } catch {
    // Continue with the operating-system preference when storage is unavailable.
  }
  return 'system'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState<ThemePreference>(readPreference)
  const [systemTheme, setSystemTheme] = useState<Theme>(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  )
  const theme = preference === 'system' ? systemTheme : preference

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => setSystemTheme(media.matches ? 'dark' : 'light')
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    try {
      localStorage.setItem('luma.gallery.theme', preference)
    } catch {
      // The selected theme still applies for this session if storage is blocked.
    }
  }, [theme, preference])

  const value = useMemo<ThemeContextValue>(() => ({
    theme,
    preference,
    setTheme: (nextTheme) => setPreference(nextTheme),
    useSystemTheme: () => setPreference('system'),
  }), [theme, preference])

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}
