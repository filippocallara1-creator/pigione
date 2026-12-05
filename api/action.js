const { act } = require('../lib/service');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const result = await act(body);
    res.status(200).json(result);
  } catch (e) {
    res.status(400).json({ error: e.message, evidence: e.evidence || null });
  }
};
