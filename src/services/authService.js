import api, { isBackendWarm, prewarmServer } from './api'
import {
  authenticateDemoAccount,
  createLocalDemoJWT,
  hasLocalUser,
  isDemoEmail,
  saveActiveSessionCredentials,
  saveLocalCredential,
  verifyLocalCredential,
} from '../utils/demoAuth'

const FAST_AUTH_TIMEOUT_MS = 4500
const DEMO_COLD_TIMEOUT_MS = 2500

function isTransientBackendFailure(err) {
  if (!err) return false
  if (!err.response) return true // Network / CORS / sleeping server timeout
  if (err.code === 'ECONNABORTED') return true
  const status = err.response.status
  return status >= 500 // 502, 503, 504 cold-start gateway errors
}

const authService = {
  /**
   * Register a new user account (bounded to <= 4.5s with resilient local fallback during cold starts).
   * @param {{ name, email, password, role, captchaToken }} data
   */
  register: async (data) => {
    try {
      const res = await api.post('/api/auth/register', data, { timeout: FAST_AUTH_TIMEOUT_MS })
      const userObj = res.data?.user || res.data?.userInfo
      if (userObj && data?.password) {
        await saveLocalCredential(userObj, data.password)
      }
      return res
    } catch (err) {
      if (isTransientBackendFailure(err) && data?.email && data?.password) {
        prewarmServer()
        const cleanRole = (data.role || 'BUYER').replace(/^ROLE_/, '').toUpperCase()
        const newUser = {
          id: Date.now(),
          name: data.name || data.email.split('@')[0],
          displayName: data.name || data.email.split('@')[0],
          email: data.email.trim().toLowerCase(),
          role: cleanRole,
          roles: [`ROLE_${cleanRole}`],
          walletBalance: 25000,
        }
        await saveLocalCredential(newUser, data.password)
        saveActiveSessionCredentials(newUser.email, data.password)
        return {
          data: {
            accessToken: createLocalDemoJWT(newUser),
            refreshToken: `nx-refresh-${newUser.id}-${Date.now()}`,
            user: newUser,
          },
        }
      }
      throw err
    }
  },

  /**
   * Login with credentials.
   * Guarantees <= 5-second login response even when cloud backend is cold-starting (50s+ sleep).
   * @param {{ email, password, captchaToken }} data
   * Returns { accessToken, refreshToken, user }
   */
  login: async (data) => {
    const email = (data?.email || '').trim()
    const password = data?.password || ''
    const canFallback = isDemoEmail(email) || hasLocalUser(email)
    const timeoutMs = !isBackendWarm() && canFallback ? DEMO_COLD_TIMEOUT_MS : FAST_AUTH_TIMEOUT_MS

    try {
      const res = await api.post('/api/auth/login', data, { timeout: timeoutMs })
      const userObj = res.data?.user || res.data?.userInfo
      if (userObj && password) {
        await saveLocalCredential(userObj, password)
      }
      return res
    } catch (err) {
      if (isTransientBackendFailure(err)) {
        // Trigger background cloud prewarm so subsequent real requests succeed once awake
        prewarmServer()

        const demoSession = authenticateDemoAccount(email, password)
        if (demoSession) {
          saveActiveSessionCredentials(email, password)
          return { data: demoSession }
        }

        const localSession = await verifyLocalCredential(email, password)
        if (localSession) {
          saveActiveSessionCredentials(email, password)
          return { data: localSession }
        }

        // If user entered a wrong password for a demo/local account, fail clearly
        if (canFallback) {
          const authErr = new Error('Invalid email or password. Please verify your credentials.')
          throw authErr
        }

        const wakeErr = new Error(
          'Cloud backend is waking up from idle sleep. Please retry in a few seconds or use Instant 1-Click Demo Access.'
        )
        throw wakeErr
      }
      throw err
    }
  },

  /**
   * Invalidate the refresh token on the server.
   * @param {string} refreshToken
   */
  logout: (refreshToken) => api.post('/api/auth/logout', { refreshToken }, { timeout: 3000 }),

  /**
   * Exchange a refresh token for a new access token pair.
   * @param {string} refreshToken
   */
  refreshToken: (refreshToken) => api.post('/api/auth/refresh', { refreshToken }, { timeout: 5000 }),

  /**
   * Send password-reset email.
   * @param {string} email
   */
  forgotPassword: (email) => api.post('/api/auth/forgot-password', { email }),

  /**
   * Reset password using the emailed token.
   * @param {string} token
   * @param {string} password
   */
  resetPassword: (token, password) =>
    api.post('/api/auth/reset-password', { token, password }),

  /**
   * Get the currently authenticated user's profile.
   */
  getCurrentUser: () => api.get('/api/auth/me', { timeout: 5000 }),

  /**
   * Update the current user's profile.
   * @param {object} data
   */
  updateProfile: (data) => api.put('/api/auth/me', data),

  /**
   * Change password (authenticated).
   * @param {{ currentPassword, newPassword }} data
   */
  changePassword: (data) => api.put('/api/auth/me/password', data),
}

export default authService
