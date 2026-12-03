const handleApiRequest = require('../src/api-handler');

module.exports = async function handler(req, res) {
  return handleApiRequest(req, res);
};
