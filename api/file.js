const fs = require('fs');
const path = require('path');

// Serves the raw input files read-only, so anyone can check what Pigione started from.
const ALLOWED = ['leases.csv', 'payees.csv', 'contractors.csv', 'maintenance.csv'];

module.exports = (req, res) => {
  const name = String(req.query.name || '');
  if (!ALLOWED.includes(name)) return res.status(404).json({ error: 'not found' });
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.status(200).send(fs.readFileSync(path.join(__dirname, '..', 'pack', name), 'utf8'));
};
