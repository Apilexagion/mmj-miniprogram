const auth = require('./utils/auth');
const miniProgramUpdate = require('./utils/mini-program-update');
App({onLaunch(){require('./utils/original-image-cache').recover();miniProgramUpdate.install(this,wx);this.identityReady=auth.initialize().then(()=>{this.identityError='';return true;}).catch(e=>{this.identityError=e.message;return false;});}});
