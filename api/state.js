const { getState } = require('../lib/service');

module.exports = async (req, res) => {
  try {
    const body = req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}) : {};
    const state = await getState(body.answers || {});
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(state);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
