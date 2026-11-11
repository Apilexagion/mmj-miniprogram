const auth = require('./utils/auth');
App({onLaunch(){this.identityReady=auth.initialize().then(()=>{this.identityError='';return true;}).catch(e=>{this.identityError=e.message;return false;});}});
