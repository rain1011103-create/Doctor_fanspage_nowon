const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.type('html').send(`
    <h1>網站運作中</h1>
    <p>時間：${new Date().toISOString()}</p>
  `);
});

app.listen(PORT, () => {
  console.log(`Listening on ${PORT}`);
});
