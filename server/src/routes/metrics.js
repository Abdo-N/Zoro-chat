import { Router } from 'express';

export function createMetricsRouter({ metrics }) {
  if (typeof metrics?.snapshot !== 'function') {
    throw new TypeError('metrics.snapshot is required');
  }

  const router = Router();
  router.get('/metrics', (req, res) => {
    res.set('Cache-Control', 'no-store');//Do not reuse old data
    res.json(metrics.snapshot());
  });//Getting the snapshot that has all the metrics info in json data type 

  return router;
}