'use strict';
// Development entry: play the bundled recording.
process.env.DIONYSUS_START = 'replay';
process.env.L0_DIR ||= require('node:path').join(__dirname, 'demo');
require('./main');
