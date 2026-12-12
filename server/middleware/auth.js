const admin=require('../config/firebase');

module.exports=async function authenticate(req,res,next){
  const header=req.headers.authorization||'';
  const token=header.startsWith('Bearer ') ? header.slice(7) : null;
  if(!token)return res.status(401).json({error:'Authentication token required'});
  try{const decoded=await admin.auth.verifyIdToken(token);req.user={uid:decoded.uid,email:decoded.email};next();}
  catch(error){res.status(401).json({error:'Invalid or expired authentication token'});}
};
