/**
 * Fast-Path Demo & Resilient Session Utility
 * Enables <= 5-second authentication even while free-tier cloud servers cold-start.
 */

const LOCAL_USERS_KEY = 'nx_local_users_v1'
const ACTIVE_SYNC_KEY = 'nx_active_sync_v1'

export const DEMO_ACCOUNT_REGISTRY = [
  {
    id: 1001,
    name: 'Alex Johnson',
    displayName: 'Alex Johnson',
    email: 'buyer1@demo.com',
    pass: 'Buyer@123!',
    role: 'BUYER',
    roles: ['ROLE_BUYER'],
    walletBalance: 250000,
    isDemoAccount: true,
    sellerLevel: 'VERIFIED',
  },
  {
    id: 1002,
    name: 'Rajesh Mehta',
    displayName: 'TechHub Official',
    email: 'seller1@demo.com',
    pass: 'Seller@123!',
    role: 'SELLER',
    roles: ['ROLE_SELLER'],
    walletBalance: 84500,
    isDemoAccount: true,
    sellerLevel: 'PLATINUM',
  },
  {
    id: 1003,
    name: 'Nexora Admin',
    displayName: 'Nexora Operations',
    email: 'admin@markettrust.com',
    pass: 'Admin@123!',
    role: 'ADMIN',
    roles: ['ROLE_ADMIN'],
    walletBalance: 500000,
    isDemoAccount: true,
    sellerLevel: 'PLATINUM',
  },
]

function base64UrlEncode(str) {
  try {
    return btoa(unescape(encodeURIComponent(str)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  } catch {
    return ''
  }
}

/**
 * Generates a structurally valid 3-segment JWT with a 24-hour expiration
 * so client-side JWT expiry checks keep the user logged in across reloads.
 */
export function createLocalDemoJWT(user) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: String(user?.id || 1001),
      email: user?.email || '',
      role: user?.role || 'BUYER',
      demoFallback: true,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 24 * 60 * 60,
    })
  )
  return `${header}.${payload}.nx-fast-session`
}

/**
 * Returns true if the token was issued by the fast-path fallback session helper.
 */
export function isDemoToken(token) {
  if (!token || typeof token !== 'string') return false
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return false
    const decoded = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
    return Boolean(decoded?.demoFallback)
  } catch {
    return false
  }
}

/**
 * Checks whether an email belongs to one of the official demo accounts.
 */
export function isDemoEmail(email = '') {
  const normalized = String(email).trim().toLowerCase()
  return DEMO_ACCOUNT_REGISTRY.some((acc) => acc.email.toLowerCase() === normalized)
}

/**
 * Authenticates exact demo credentials locally when the cloud server is sleeping.
 */
export function authenticateDemoAccount(email = '', password = '') {
  const normalized = String(email).trim().toLowerCase()
  const match = DEMO_ACCOUNT_REGISTRY.find(
    (acc) => acc.email.toLowerCase() === normalized && acc.pass === password
  )
  if (!match) return null

  const { pass: _ignored, ...safeUser } = match
  const accessToken = createLocalDemoJWT(safeUser)
  const refreshToken = `nx-refresh-${safeUser.id}-${Date.now()}`

  return {
    accessToken,
    refreshToken,
    user: safeUser,
  }
}

async function hashPassword(password, salt) {
  const text = `${salt}:${password}`
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const data = new TextEncoder().encode(text)
    const digest = await window.crypto.subtle.digest('SHA-256', data)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  // Fallback non-crypto hash for insecure HTTP environments
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16)
}

function getLocalUsers() {
  if (typeof window === 'undefined') return []
  try {
    const raw = localStorage.getItem(LOCAL_USERS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function hasLocalUser(email = '') {
  const normalized = String(email).trim().toLowerCase()
  return getLocalUsers().some((u) => u.email?.toLowerCase() === normalized)
}

/**
 * Caches a salted password hash + safe user profile after registration or successful login
 * so subsequent sign-ins complete in < 4 seconds even during backend cold starts.
 */
export async function saveLocalCredential(user, password) {
  if (typeof window === 'undefined' || !user?.email || !password) return
  try {
    const email = String(user.email).trim().toLowerCase()
    const salt = Math.random().toString(36).slice(2, 12)
    const passwordHash = await hashPassword(password, salt)
    const existing = getLocalUsers().filter((u) => u.email?.toLowerCase() !== email)

    const record = {
      salt,
      passwordHash,
      email,
      user: {
        id: user.id || Date.now(),
        name: user.name || user.displayName || email.split('@')[0],
        displayName: user.displayName || user.name || email.split('@')[0],
        email,
        role: (user.role || 'BUYER').replace(/^ROLE_/, ''),
        roles: user.roles || [`ROLE_${(user.role || 'BUYER').replace(/^ROLE_/, '')}`],
        walletBalance: user.walletBalance ?? 25000,
      },
    }

    localStorage.setItem(LOCAL_USERS_KEY, JSON.stringify([record, ...existing].slice(0, 20)))
  } catch {
    // non-fatal
  }
}

export async function verifyLocalCredential(email = '', password = '') {
  if (typeof window === 'undefined' || !email || !password) return null
  try {
    const normalized = String(email).trim().toLowerCase()
    const record = getLocalUsers().find((u) => u.email?.toLowerCase() === normalized)
    if (!record) return null

    const candidateHash = await hashPassword(password, record.salt)
    if (candidateHash !== record.passwordHash) return null

    const accessToken = createLocalDemoJWT(record.user)
    const refreshToken = `nx-refresh-${record.user.id}-${Date.now()}`
    return {
      accessToken,
      refreshToken,
      user: record.user,
    }
  } catch {
    return null
  }
}

export function saveActiveSessionCredentials(email, password) {
  if (typeof window === 'undefined' || !email || !password) return
  try {
    sessionStorage.setItem(
      ACTIVE_SYNC_KEY,
      btoa(unescape(encodeURIComponent(JSON.stringify({ email, password }))))
    )
  } catch {
    // ignore
  }
}

export function getActiveSessionCredentials() {
  if (typeof window === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(ACTIVE_SYNC_KEY)
    if (!raw) return null
    return JSON.parse(decodeURIComponent(escape(atob(raw))))
  } catch {
    return null
  }
}

export function clearActiveSessionCredentials() {
  if (typeof window === 'undefined') return
  try {
    sessionStorage.removeItem(ACTIVE_SYNC_KEY)
  } catch {
    // ignore
  }
}
