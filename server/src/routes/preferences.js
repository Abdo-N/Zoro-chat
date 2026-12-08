import { Router } from 'express';

export const AVAILABLE_THEMES = Object.freeze([
  'ocean',
  'midnight',
  'graphite',
  'violet-night',
  'emerald-night',
  'forest',
  'rose',
  'sand',
]);

export function createPreferencesRouter({ requireAuth, preferencesRepo }) {
  if (typeof requireAuth !== 'function') {
    throw new TypeError('requireAuth middleware is required');
  }
  if (
    typeof preferencesRepo?.getForUser !== 'function'
    || typeof preferencesRepo?.saveForUser !== 'function'
  ) {
    throw new TypeError('preferencesRepo dependencies are incomplete');
  }

  const router = Router();
  router.use(requireAuth);

  router.get('/preferences', (req, res) => {
    res.json(preferencesRepo.getForUser(req.user.id));
  });

  router.put('/preferences', (req, res) => {
    const { theme } = req.body ?? {};
    if (!AVAILABLE_THEMES.includes(theme)) {
      return res.status(400).json({
        error: `theme must be one of: ${AVAILABLE_THEMES.join(', ')}`,
      });
    }
    return res.json(preferencesRepo.saveForUser(req.user.id, theme));
  });

  return router;
}
