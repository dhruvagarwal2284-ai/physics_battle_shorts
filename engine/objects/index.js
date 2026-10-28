// Object registry for Node (the browser registers each object on PBS.objects).
'use strict';

module.exports = {
  sword: require('./sword'),
  bow: require('./bow'),
  arrow: require('./arrow'),
  hammer: require('./hammer'),
  shield: require('./shield'),
};
