export function navigate(path: string, replace = false) {
  if (replace) window.history.replaceState({}, '', path)
  else window.history.pushState({}, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function safeReturnPath(value: string | null) {
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/account'
}
