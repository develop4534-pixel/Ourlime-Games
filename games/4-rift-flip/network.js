(function (root) {
  "use strict";

  function RiftFlipNet(url) {
    this.url = url;
    this.socket = null;
    this.listeners = new Map();
    this.joined = false;
    this.closedByUser = false;
  }

  RiftFlipNet.validUrl = function (value) {
    if (typeof value !== "string" || value.length > 200) return false;
    try {
      var url = new URL(value.trim());
      if (url.protocol === "wss:") return true;
      if (url.protocol !== "ws:") return false;
      return /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[a-z0-9-]+\.local)$/i.test(url.hostname);
    } catch (error) {
      return false;
    }
  };

  RiftFlipNet.prototype.on = function (type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(callback);
    return this;
  };

  RiftFlipNet.prototype.emit = function (type, message) {
    var callbacks = this.listeners.get(type);
    if (!callbacks) return;
    callbacks.forEach(function (callback) {
      try {
        callback(message);
      } catch (error) {
        console.error("Rift Flip network listener failed:", error);
      }
    });
  };

  RiftFlipNet.prototype.connect = function (intent) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (!RiftFlipNet.validUrl(self.url)) {
        reject(new Error("Use a secure wss:// server URL. ws:// is allowed only on a private development network."));
        return;
      }

      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        self.closedByUser = true;
        if (self.socket) self.socket.close();
        reject(new Error("The room server did not respond. It may still be starting."));
      }, 65000);

      try {
        self.socket = new WebSocket(self.url);
      } catch (error) {
        clearTimeout(timer);
        reject(new Error("Could not open the multiplayer connection: " + error.message));
        return;
      }

      self.socket.addEventListener("open", function () {
        self.socket.send(JSON.stringify(intent));
      });

      self.socket.addEventListener("message", function (event) {
        if (typeof event.data !== "string" || event.data.length > 30000) return;
        var message;
        try {
          message = JSON.parse(event.data);
        } catch (error) {
          return;
        }
        if (!message || typeof message.t !== "string") return;

        if (message.t === "error") {
          self.emit("error", message);
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            self.closedByUser = true;
            self.socket.close();
            reject(new Error(message.message || "The room request was rejected."));
          }
          return;
        }

        if (message.t === "joined" && !settled) {
          settled = true;
          self.joined = true;
          clearTimeout(timer);
          resolve(message);
        }
        self.emit(message.t, message);
      });

      self.socket.addEventListener("error", function () {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error("Could not reach the multiplayer server."));
        } else {
          self.emit("disconnect", { message: "The multiplayer connection failed." });
        }
      });

      self.socket.addEventListener("close", function () {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(new Error("The server closed the connection before joining."));
        } else if (!self.closedByUser) {
          self.joined = false;
          self.emit("disconnect", { message: "The multiplayer connection was closed." });
        }
      });
    });
  };

  RiftFlipNet.prototype.send = function (message) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || !this.joined) return false;
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      console.error("Rift Flip could not send a network message:", error);
      return false;
    }
  };

  RiftFlipNet.prototype.close = function () {
    this.closedByUser = true;
    if (!this.socket) return;
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ t: "leave" }));
    }
    this.socket.close(1000, "Left room");
  };

  root.RiftFlipNet = RiftFlipNet;
})(window);
