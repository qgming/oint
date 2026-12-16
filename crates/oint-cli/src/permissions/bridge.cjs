const http = require("node:http");

module.exports = function createBridge(configuration) {
  return function request(route, payload, signal) {
    const body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > 1048576) return Promise.reject(new Error("Permission request is too large"));
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("Permission request was cancelled"));
      const connection = http.request(new URL(route, configuration.endpoint), {
        method: "POST",
        headers: {
          authorization: "Bearer " + configuration.token,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
        timeout: 3600000,
      }, response => {
        let data = "";
        response.setEncoding("utf8");
        response.on("data", chunk => {
          data += chunk;
          if (Buffer.byteLength(data) > 1048576) connection.destroy(new Error("Permission response is too large"));
        });
        response.on("end", () => {
          signal?.removeEventListener("abort", abort);
          try {
            if (response.statusCode !== 200) throw new Error("Oint permission policy is unavailable");
            resolve(JSON.parse(data));
          } catch (error) {
            reject(error);
          }
        });
      });
      const abort = () => connection.destroy(new Error("Permission request was cancelled"));
      signal?.addEventListener("abort", abort, { once: true });
      connection.on("timeout", () => connection.destroy(new Error("Permission request timed out")));
      connection.on("error", error => {
        signal?.removeEventListener("abort", abort);
        reject(error);
      });
      connection.end(body);
    });
  };
};
