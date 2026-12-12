import React, { createContext, useContext, useEffect, useState } from 'react';
import { auth, firebaseConfigured } from '../services/firebase';
import { onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut, updateProfile } from 'firebase/auth';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user,setUser]=useState(null);
  const [loading,setLoading]=useState(firebaseConfigured);
  useEffect(()=>{
    if(!firebaseConfigured||!auth){setLoading(false);return()=>{}}
    return onAuthStateChanged(auth,current=>{setUser(current);setLoading(false)});
  },[]);
  const login=(email,password)=>signInWithEmailAndPassword(auth,email,password);
  const register=(email,password)=>createUserWithEmailAndPassword(auth,email,password);
  const resetPassword=email=>sendPasswordResetEmail(auth,email);
  const logout=()=>signOut(auth);
  const updateAccountProfile=async displayName=>{
    if(!auth?.currentUser)throw new Error('You must be signed in to update your profile.');
    await updateProfile(auth.currentUser,{displayName});
  };
  return <AuthContext.Provider value={{user,loading,login,register,resetPassword,logout,updateAccountProfile,firebaseConfigured}}>{children}</AuthContext.Provider>;
}

export const useAuth=()=>useContext(AuthContext);
