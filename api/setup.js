const { loadPack } = require('../lib/pack');
const chain = require('../lib/chain');

// One-off devnet bootstrap (idempotent). Protected by a key so strangers can't drain the faucet SOL.
module.exports = async (req, res) => {
  if (!process.env.SETUP_KEY || req.query.key !== process.env.SETUP_KEY) return res.status(401).json({ error: 'unauthorized' });
  try {
    // wallets for every unit in the files, including the ones still waiting for an answer
    const pack = loadPack({});
    pack.contractorNames = require('../lib/pack').loadMaintenance({}).contractors.map((c) => c.name);
    const result = await chain.setup(pack);
    result.memoRequired = await chain.memoRequired();
    result.addresses = chain.addresses(pack);
    res.status(200).json(result);
  } catch (e) {
    res.status(500).json({ error: e.message, stack: e.stack });
  }
};
