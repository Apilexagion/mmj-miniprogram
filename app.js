const auth = require('./utils/auth');
App({onLaunch(){require('./utils/original-image-cache').recover();this.identityReady=auth.initialize().then(()=>{this.identityError='';return true;}).catch(e=>{this.identityError=e.message;return false;});}});
