"use strict";

const { main } = require("./src/cli");

main()
  .then((exitCode) => {
    if (typeof exitCode === "number") {
      process.exitCode = exitCode;
    }
  })
  .catch((err) => {
    console.error("Fatal error:", err.message);
    process.exitCode = 1;
  });
