// Object registry for Node (the browser registers each object on PBS.objects).
'use strict';

module.exports = {
  sword: require('./sword'),
  bow: require('./bow'),
  arrow: require('./arrow'),
  hammer: require('./hammer'),
  shield: require('./shield'),
  // Season 2 exhibition fighters (not on the official roster; see registry exhibition_only).
  flail: require('./flail'),
  spear: require('./spear'),
};
