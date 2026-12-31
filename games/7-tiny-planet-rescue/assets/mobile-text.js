(function () {
  'use strict';

  var minimumCssFontSize = 13.5;
  var ignoredScenes = { Boot: true, Backdrop: true, Game: true };
  var attempts = 0;
  var timer = window.setInterval(install, 50);

  function getLayout(scene, game) {
    if (scene && scene.app && scene.app.lay) return scene.app.lay;

    var activeScenes = game.scene.getScenes(true);
    for (var i = 0; i < activeScenes.length; i += 1) {
      if (activeScenes[i].app && activeScenes[i].app.lay) return activeScenes[i].app.lay;
    }
    return null;
  }

  function getMinimumFontSize(layout) {
    if (!layout || !layout.portrait || !layout.scale || !layout.dpr ||
        layout.W / layout.dpr > 480 || layout.H / layout.dpr > 700) return 0;
    return Math.ceil(minimumCssFontSize * layout.dpr / layout.scale);
  }

  function patchTextFactory(scene, game) {
    var key = scene.scene && scene.scene.key;
    if (ignoredScenes[key] || !scene.add || typeof scene.add.text !== 'function' ||
        scene.add.text._mobileTextPatched) return;

    var originalText = scene.add.text;
    var patchedText = function () {
      var args = Array.prototype.slice.call(arguments);
      var style = args[3];
      var layout = getLayout(scene, game);
      var minimumFontSize = getMinimumFontSize(layout);

      if (minimumFontSize && style && typeof style === 'object' && style.fontSize !== undefined) {
        var currentFontSize = parseFloat(style.fontSize);
        if (isFinite(currentFontSize) && currentFontSize < minimumFontSize) {
          var nextStyle = {};
          for (var key in style) {
            if (Object.prototype.hasOwnProperty.call(style, key)) nextStyle[key] = style[key];
          }
          nextStyle.fontSize = minimumFontSize;
          args[3] = nextStyle;
        }
      }

      return originalText.apply(this, args);
    };
    patchedText._mobileTextPatched = true;
    scene.add.text = patchedText;
  }

  function resizeExistingMenuText(scene, layout) {
    var minimumFontSize = getMinimumFontSize(layout);
    if (!minimumFontSize) return;

    function visit(objects) {
      for (var i = 0; i < objects.length; i += 1) {
        var object = objects[i];
        if (!object.visible || object.alpha === 0) continue;

        if (object.type === 'Text' && object.style && typeof object.setFontSize === 'function') {
          var currentFontSize = parseFloat(object.style.fontSize);
          if (isFinite(currentFontSize) && currentFontSize * object.scaleX < minimumFontSize) {
            object.setFontSize(minimumFontSize);
          }
        }
        if (object.list) visit(object.list);
      }
    }

    visit(scene.children.list);
  }

  function install() {
    var game = window.__gamesOurlimeTinyPlanetRescueGame;
    if (!game || !game.scene) {
      attempts += 1;
      if (attempts >= 300) {
        window.clearInterval(timer);
        console.error('Tiny Planet Rescue mobile text sizing could not connect to the game.');
      }
      return;
    }

    var scenes = game.scene.getScenes(false);
    var activeScenes = game.scene.getScenes(true);
    var layout = getLayout(null, game);
    if (!scenes.length || !layout) {
      attempts += 1;
      if (attempts >= 300) {
        window.clearInterval(timer);
        console.error('Tiny Planet Rescue mobile text sizing could not read the game layout.');
      }
      return;
    }

    for (var i = 0; i < scenes.length; i += 1) patchTextFactory(scenes[i], game);
    for (var j = 0; j < activeScenes.length; j += 1) {
      if (activeScenes[j].scene && activeScenes[j].scene.key === 'Menu') {
        resizeExistingMenuText(activeScenes[j], layout);
      }
    }

    window.clearInterval(timer);
  }

  window.addEventListener('pagehide', function () {
    window.clearInterval(timer);
  }, { once: true });
})();
