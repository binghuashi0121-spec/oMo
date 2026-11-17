<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth';
import AppIcon from '@/components/AppIcon.vue';
import brandLogo from '@/assets/brand/oMo_logo.png';
import vehicleImage from '../../../omo-mini-program/pictures/querenyongche/car.png';

const router = useRouter(); const route = useRoute(); const auth = useAuthStore(); const loading = ref(false);
const form = reactive({ username: '', password: '' });
const forcePasswordOpen = ref(false); const passwordLoading = ref(false); const passwordForm = reactive({ currentPassword: '', newPassword: '', confirmPassword: '' });
watch(() => auth.user?.mustChangePassword, (required) => { forcePasswordOpen.value = Boolean(required); }, { immediate: true });
async function submit() {
  if (loading.value) return;
  if (!form.username || !form.password) { ElMessage.warning('请输入账号和密码'); return; }
  loading.value = true;
  try { await auth.login(form.username, form.password); if (auth.user?.mustChangePassword) { passwordForm.currentPassword = form.password; form.password = ''; return; } await router.replace(String(route.query.redirect || '/overview')); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : '登录失败'); }
  finally { loading.value = false; }
}
async function changePassword() { if (!passwordForm.currentPassword) { ElMessage.warning('请输入当前密码'); return; } if (passwordForm.newPassword.length < 12 || !/[A-Z]/.test(passwordForm.newPassword) || !/[a-z]/.test(passwordForm.newPassword) || !/\d/.test(passwordForm.newPassword)) { ElMessage.warning('新密码至少 12 位，并包含大小写字母和数字'); return; } if (passwordForm.newPassword !== passwordForm.confirmPassword) { ElMessage.warning('两次输入的新密码不一致'); return; } passwordLoading.value = true; try { await auth.changePassword(passwordForm.currentPassword, passwordForm.newPassword); Object.assign(passwordForm, { currentPassword: '', newPassword: '', confirmPassword: '' }); forcePasswordOpen.value = false; ElMessage.success('密码已修改，请妥善保管'); await router.replace(String(route.query.redirect || '/overview')); } catch (error) { ElMessage.error(error instanceof Error ? error.message : '密码修改失败'); } finally { passwordLoading.value = false; } }
async function leaveFirstLogin() { await auth.logout(); Object.assign(passwordForm, { currentPassword: '', newPassword: '', confirmPassword: '' }); forcePasswordOpen.value = false; }
</script>

<template>
  <main class="login-page">
    <svg class="login-landscape" viewBox="0 0 1721 914" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="login-mountain-wash" x2="0" y2="1">
          <stop stop-color="#f8e5dd" stop-opacity=".58" />
          <stop offset="1" stop-color="#fff9f6" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path fill="url(#login-mountain-wash)" d="M0 472C52 491 95 412 132 420S216 491 273 478 346 414 386 446 461 493 516 471 603 418 657 429 721 446 766 430 859 363 889 374 962 432 1017 453 1146 432 1206 472 1329 523 1381 500 1470 465 1514 494 1580 601 1636 576 1694 553 1721 562V804H0Z" />
      <path fill="#f9e7df" opacity=".4" d="M0 605C91 563 138 575 204 598S327 646 406 620 521 554 584 576 672 651 748 635 859 585 947 629 1058 697 1168 650 1265 608 1370 657 1513 710 1600 671 1671 645 1721 672V879H0Z" />
      <path fill="#fbeee8" opacity=".65" d="M0 681C139 636 224 664 337 714S570 727 725 699 950 735 1090 719 1318 698 1458 727 1640 745 1721 717V914H0Z" />
    </svg>

    <svg class="login-footer" viewBox="0 804 1721 110" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="login-footer-wash">
          <stop stop-color="#ff923c" />
          <stop offset=".55" stop-color="#f45a24" />
          <stop offset="1" stop-color="#ffad72" />
        </linearGradient>
      </defs>
      <path fill="#ffdcc2" opacity=".7" d="M0 804C259 861 362 924 738 914S1363 864 1721 808V914H0Z" />
      <path fill="url(#login-footer-wash)" d="M0 840C213 852 334 915 614 914H1721V817C1336 893 1218 914 846 914H0Z" />
      <path fill="#ff8b3a" opacity=".45" d="M1181 914C1390 879 1502 839 1721 809V914Z" />
    </svg>

    <div class="login-stage">
    <div class="login-brand">
      <img :src="brandLogo" alt="oMo共享车" width="160" height="56" />
    </div>

    <section class="login-visual" aria-labelledby="login-product-title">
      <div class="login-message">
        <div class="login-title-row">
          <span class="login-title-stripes" aria-hidden="true"><i /><i /></span>
          <h1 id="login-product-title">景区运营<span>工作台</span></h1>
        </div>
        <p>车辆地图<span>｜</span>订单管理<span>｜</span>财务中心<span>｜</span>系统诊断</p>
      </div>

      <div class="login-product-scene" aria-hidden="true">
        <svg class="login-orbit" viewBox="0 0 800 400" fill="none">
          <ellipse cx="400" cy="184" rx="365" ry="88" stroke="#ffb479" stroke-width="1.5" />
          <ellipse class="login-orbit-light" cx="400" cy="184" rx="365" ry="88" pathLength="100" stroke="#f45a24" stroke-width="2" stroke-dasharray="9 91" />
        </svg>
        <div class="login-float login-float-location">
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m5 25 11-4 15 5 10-4 5 18-14 4-17-5-13 4Z M16 21l-1 18 M31 26l1 18" />
            <path d="M34 12c0 8-10 18-10 18S14 20 14 12a10 10 0 0 1 20 0Z" fill="currentColor" stroke="#fff8f4" stroke-width="1.5" />
            <circle cx="24" cy="12" r="4" fill="#fff" stroke="none" />
          </svg>
        </div>
        <div class="login-float login-float-vehicle">
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 10h34 M15 10l-5 20 M37 10v20 M8 30h32v8H6l2-8Z M22 22h8v8 M7 26h7" />
            <circle cx="13" cy="39" r="5" fill="#fff8f4" />
            <circle cx="35" cy="39" r="5" fill="#fff8f4" />
          </svg>
        </div>
        <div class="login-float login-float-chart">
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 26 17 17l9 4L43 5 M36 5h7v7" />
            <path d="M5 33h6v11H5Z M17 27h6v17h-6Z M29 21h6v23h-6Z M41 16h5v28h-5Z" fill="currentColor" stroke="none" />
          </svg>
        </div>
        <div class="login-float login-float-layers">
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m5 15 19-10 19 10-19 10Z M5 24l19 10 19-10 M5 33l19 10 19-10" />
          </svg>
        </div>
        <div class="login-platform">
          <svg viewBox="0 0 800 150" fill="none">
            <ellipse cx="400" cy="89" rx="359" ry="53" fill="#ffeadf" fill-opacity=".25" stroke="#ffe1cd" stroke-width="3" />
            <ellipse cx="400" cy="78" rx="359" ry="53" fill="#fff" fill-opacity=".5" stroke="#fff" stroke-width="9" />
            <ellipse cx="400" cy="75" rx="302" ry="38" stroke="#ffad71" stroke-width="3" />
            <path d="M101 79c16 21 147 38 299 38s283-17 299-38" stroke="#f45a24" stroke-opacity=".28" stroke-width="4" />
          </svg>
        </div>
        <span class="login-ground-shadow" />
        <img class="login-vehicle" :src="vehicleImage" alt="" width="410" height="410" fetchpriority="high" />
      </div>
    </section>

    <section class="login-panel" aria-labelledby="login-form-title">
      <div class="login-form-wrap">
        <header class="login-card-heading">
          <svg class="login-admin-symbol" viewBox="0 0 72 80" aria-hidden="true">
            <defs><linearGradient id="login-shield-fill" x2="1" y2="1"><stop stop-color="#ff9b39" /><stop offset="1" stop-color="#f45a24" /></linearGradient></defs>
            <path d="M36 2 69 16v25c0 18-15 30-33 37C18 71 3 59 3 41V16Z" fill="url(#login-shield-fill)" />
            <circle cx="36" cy="29" r="8" fill="#fff" />
            <path d="M21 54c0-9 6-14 15-14s15 5 15 14Z" fill="#fff" />
          </svg>
          <div>
            <h2 id="login-form-title">管理员登录</h2>
            <p>景区运营管理系统</p>
          </div>
        </header>

        <div v-if="route.query.expired === '1'" class="login-notices">
          <el-alert v-if="route.query.expired === '1'" title="会话已过期" description="为保护管理数据，请重新登录。" type="info" :closable="false" show-icon><template #icon><AppIcon name="info" /></template></el-alert>
        </div>

        <el-form class="login-form" label-position="top" size="large" :aria-busy="loading" @submit.prevent="submit">
          <el-form-item label="管理员账号" for="login-username">
            <el-input id="login-username" v-model="form.username" autocomplete="username" placeholder="请输入管理员账号"><template #prefix><AppIcon name="user" /></template></el-input>
          </el-form-item>
          <el-form-item label="密码" for="login-password">
            <el-input id="login-password" v-model="form.password" type="password" autocomplete="current-password" placeholder="请输入密码" show-password><template #prefix><AppIcon name="lock" /></template></el-input>
          </el-form-item>
          <el-button native-type="submit" type="primary" size="large" class="login-submit" :loading="loading" :disabled="loading">
            <span>登录</span><AppIcon v-if="!loading" name="arrow" />
          </el-button>
        </el-form>
      </div>
    </section>
    </div>
  </main>
  <el-dialog v-model="forcePasswordOpen" class="login-password-dialog" title="首次登录必须修改密码" width="min(520px, calc(100vw - 32px))" :show-close="false" :close-on-click-modal="false" :close-on-press-escape="false">
    <el-alert title="初始化密码仅可用于首次登录" description="新密码至少 12 位，并同时包含大写字母、小写字母和数字。修改完成前无法访问业务数据。" type="warning" :closable="false" show-icon><template #icon><AppIcon name="warning" /></template></el-alert>
    <el-form label-position="top" class="dialog-form">
      <el-form-item label="当前密码"><el-input v-model="passwordForm.currentPassword" type="password" autocomplete="current-password" show-password /></el-form-item>
      <el-form-item label="新密码"><el-input v-model="passwordForm.newPassword" type="password" autocomplete="new-password" show-password /></el-form-item>
      <el-form-item label="再次输入新密码"><el-input v-model="passwordForm.confirmPassword" type="password" autocomplete="new-password" show-password @keyup.enter="changePassword" /></el-form-item>
    </el-form>
    <template #footer><el-button @click="leaveFirstLogin">退出登录</el-button><el-button type="primary" :loading="passwordLoading" @click="changePassword">修改密码并进入系统</el-button></template>
  </el-dialog>
</template>

<style scoped>
@font-face {
  font-family: 'oMo Login Display';
  src: url('../assets/fonts/omo-login-display.woff2') format('woff2');
  font-style: normal;
  font-weight: 900;
  font-display: swap;
}

:global(html:has(.login-page)),
:global(body:has(.login-page)),
:global(#app:has(.login-page)) {
  min-width: 0;
}

.login-page {
  --login-orange: #f45a24;
  --login-ink: #20242b;
  --login-muted: #6b717c;
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100svh;
  overflow: hidden;
  color: var(--login-ink);
  background: radial-gradient(ellipse at 74% 40%, #fff0e880, transparent 55%), #fffaf8;
}

.login-stage {
  --login-stage-height: clamp(720px, 100svh, 1080px);
  position: relative;
  display: grid;
  grid-template-columns: 55% 45%;
  width: 100%;
  max-width: 1920px;
  height: var(--login-stage-height);
  container-type: inline-size;
}

.login-footer {
  position: absolute;
  bottom: 0;
  left: 0;
  z-index: -1;
  width: 100%;
  height: clamp(160px, 22svh, 240px);
  pointer-events: none;
}

.login-landscape {
  position: absolute;
  inset: 0;
  z-index: -1;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.login-brand {
  position: absolute;
  top: clamp(28px, 4.4%, 48px);
  left: clamp(40px, 5.2cqw, 100px);
  z-index: 2;
}

.login-brand img {
  display: block;
  width: clamp(140px, 9.3cqw, 180px);
  height: auto;
}

.login-visual {
  position: relative;
  min-width: 0;
}

.login-message {
  position: absolute;
  top: clamp(160px, 20.5%, 230px);
  left: 7cqw;
  right: 12px;
}

.login-title-row {
  display: flex;
  align-items: center;
  gap: clamp(20px, 1.85cqw, 34px);
}

.login-title-stripes {
  display: flex;
  gap: 9px;
  flex: 0 0 auto;
  height: clamp(52px, 4.6cqw, 82px);
  padding-left: 12px;
  transform: skewX(-29deg);
}

.login-title-stripes i {
  width: clamp(24px, 1.95cqw, 36px);
  background: #ff7a1f;
}

.login-title-stripes i + i {
  background: #ffc9a8;
}

.login-message h1 {
  position: relative;
  margin: 0;
  font-family: 'oMo Login Display', sans-serif;
  font-size: clamp(48px, 4.6cqw, 88px);
  font-weight: 900;
  line-height: 1.25;
  letter-spacing: -.025em;
  white-space: nowrap;
  transform: skewX(-10deg);
  transform-origin: left center;
}

.login-message h1::after {
  position: absolute;
  bottom: -13px;
  left: 2px;
  width: 1.24em;
  height: 5px;
  background: var(--login-orange);
  content: '';
}

.login-message h1 span {
  color: #f35a1f;
}

.login-message p {
  display: flex;
  align-items: center;
  gap: clamp(10px, 1.2cqw, 22px);
  margin: 38px 0 0 4cqw;
  color: #51565e;
  font-size: clamp(14px, 1.3cqw, 23px);
  font-weight: 500;
  white-space: nowrap;
}

.login-message p span {
  color: #737780;
  font-size: .85em;
}

.login-product-scene {
  position: absolute;
  right: 4%;
  bottom: 9%;
  left: 8%;
  height: 46%;
  max-height: 530px;
}

.login-orbit {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.login-orbit-light {
  opacity: 0;
}

.login-float {
  position: absolute;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 16%;
  aspect-ratio: 1.15;
  color: #ff771e;
  background: #ffffff8c;
  border: 2px solid #fffffff2;
  border-radius: 16px;
  transform: skewY(-9deg);
}

.login-float :deep(.app-icon),
.login-float > svg {
  width: 52%;
  height: 52%;
}

@media (hover: hover) and (pointer: fine) {
  .login-float:hover {
    z-index: 3;
    transform: skewY(-9deg) translateY(-6px) scale(1.1);
    background: #ffffffd9;
    box-shadow: 0 12px 24px #c25b2324;
    animation-play-state: paused;
  }
}

.login-float-location { top: 2%; left: 18%; }
.login-float-vehicle { top: 35%; left: 7%; }
.login-float-chart { top: 7%; right: 10%; }
.login-float-layers { top: 42%; right: 6%; }

.login-platform {
  position: absolute;
  right: 1%;
  bottom: -12px;
  left: 1%;
  filter: drop-shadow(0 23px 17px #b35d3524);
}

.login-platform svg {
  display: block;
  width: 100%;
  height: auto;
}

.login-ground-shadow {
  position: absolute;
  right: 26%;
  bottom: 32px;
  left: 26%;
  height: 28px;
  background: #533e3140;
  border-radius: 50%;
  filter: blur(13px);
}

.login-vehicle {
  position: absolute;
  bottom: -32px;
  left: 22%;
  z-index: 2;
  width: 56%;
  max-width: 520px;
  height: auto;
  filter: drop-shadow(0 12px 9px #543b3120);
}

.login-panel {
  position: relative;
  display: flex;
  align-items: center;
  padding: 110px clamp(32px, 4.5cqw, 88px) 120px 28px;
}

.login-form-wrap {
  position: relative;
  width: 100%;
  max-width: 680px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: clamp(600px, calc(var(--login-stage-height) * .705), 680px);
  padding: clamp(40px, 3.5cqw, 64px);
  border-radius: 26px;
  background: linear-gradient(145deg, #fff, #fffdfc);
  box-shadow: 0 18px 55px #bd5d3220, inset 0 0 0 1px #ffe1d2;
}

.login-form-wrap::before {
  position: absolute;
  top: -15px;
  right: 0;
  width: 35%;
  height: 28px;
  border-radius: 28px 28px 0 0;
  background: linear-gradient(105deg, #ff952d, #ff7a1f);
  clip-path: polygon(10% 0, 100% 0, 100% 100%, 0 100%);
  content: '';
}

.login-card-heading {
  display: flex;
  align-items: center;
  gap: clamp(22px, 2.1cqw, 38px);
  margin: 0 0 64px;
}

.login-admin-symbol {
  flex: none;
  width: clamp(54px, 4.25cqw, 76px);
  height: auto;
}

.login-card-heading > div {
  min-width: 0;
  padding-left: clamp(22px, 2.1cqw, 38px);
  border-left: 1px solid #8b8c90;
}

.login-card-heading h2 {
  margin: -6px 0 4px;
  font-size: clamp(28px, 2.45cqw, 44px);
  font-weight: 750;
  line-height: 1.35;
  letter-spacing: .01em;
  white-space: nowrap;
}

.login-card-heading p {
  margin: 0;
  color: var(--login-muted);
  font-size: clamp(14px, 1.25cqw, 22px);
  letter-spacing: .12em;
  white-space: nowrap;
}

.login-notices {
  display: grid;
  gap: 10px;
  margin: -36px 0 26px;
}

.login-notices :deep(.el-alert) {
  --el-alert-bg-color: #fff2e9;
  padding: 10px 12px;
  color: #864018;
  border-radius: 9px;
}

.login-notices :deep(.el-alert__icon) { width: 17px; font-size: 17px; }
.login-notices :deep(.el-alert__content) { padding-left: 9px; }
.login-notices :deep(.el-alert__title) { color: #864018; font-size: 12px; font-weight: 600; line-height: 1.5; }
.login-notices :deep(.el-alert__description) { margin: 2px 0 0; color: #864018; font-size: 12px; line-height: 1.5; }

.login-form :deep(.el-form-item) { margin-bottom: 30px; }
.login-form :deep(.el-form-item__label) { height: auto; margin-bottom: 10px; color: var(--login-ink); font-size: 17px; font-weight: 650; line-height: 1.5; }
.login-form :deep(.el-input__wrapper) { min-height: 56px; padding: 1px 20px; border-radius: 12px; background: #fff; box-shadow: 0 0 0 1px #dfe2e6 inset; }
.login-form :deep(.el-input__inner) { height: 54px; color: var(--login-ink); font-size: 16px; caret-color: #cf491a; }
.login-form :deep(.el-input__inner::placeholder) { color: var(--login-muted); }
.login-form :deep(.el-input__prefix) { margin-right: 12px; color: #41464f; font-size: 22px; }
.login-form :deep(.el-input__password) { padding: 8px; margin-right: -8px; color: var(--login-muted); font-size: 19px; }
.login-form :deep(.el-input__wrapper:hover) { box-shadow: 0 0 0 1px #c4b7b0 inset; }
.login-form :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--login-orange) inset, 0 3px 12px #f45a2417; }

.login-submit {
  position: relative;
  width: 100%;
  min-height: 58px;
  margin-top: 7px;
  padding: 0 24px;
  color: #fff;
  border: 0;
  border-radius: 12px;
  background: linear-gradient(105deg, #f76820, #ed4d13);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: .3em;
}

.login-submit :deep(> span) { width: 100%; justify-content: center; }
.login-submit :deep(.app-icon) { position: absolute; right: 25px; width: 28px; height: 28px; stroke-width: 1.8; }
.login-submit:hover:not(:disabled) { color: #fff; background: linear-gradient(105deg, #ee5b18, #df420e); box-shadow: 0 8px 18px #e84a1626; }
.login-submit:active:not(:disabled) { transform: translateY(1px); box-shadow: 0 3px 8px #e84a161a; }
.login-submit.is-disabled { color: #fff; background: #b66543; }
.login-form :deep(.el-input__password:focus-visible), .login-submit:focus-visible { outline: 3px solid #a63c15; outline-offset: 4px; }

:global(.login-password-dialog) {
  max-height: calc(100svh - 32px);
  margin-top: max(16px, 10vh);
  overflow-y: auto;
}

@keyframes login-float-drift {
  0%, 100% { translate: 0 0; }
  50% { translate: 0 -4px; }
}

@keyframes login-enter {
  from { opacity: .35; transform: translateY(10px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes login-orbit-trace {
  0% { opacity: 0; stroke-dashoffset: 85; }
  15%, 75% { opacity: .8; }
  100% { opacity: 0; stroke-dashoffset: -15; }
}

@media (prefers-reduced-motion: no-preference) {
  .login-message, .login-form-wrap { animation: login-enter 550ms cubic-bezier(.16, 1, .3, 1) both; }
  .login-orbit-light { animation: login-orbit-trace 1800ms 180ms ease-out both; }
  .login-float { animation: login-float-drift 7s ease-in-out infinite; transition: transform 220ms ease-out, box-shadow 220ms ease-out, background-color 220ms ease-out; }
  .login-float-vehicle, .login-float-chart { animation-delay: -3.5s; }
  .login-form :deep(.el-input__wrapper), .login-submit { transition: box-shadow 180ms ease-out, transform 120ms ease-out, background-color 180ms ease-out; }
}

@media (max-width: 1099px) and (min-width: 901px) {
  .login-stage { grid-template-columns: 48% 52%; }
  .login-message { left: 38px; }
  .login-title-row { gap: 16px; }
  .login-title-stripes { height: 42px; gap: 6px; padding-left: 5px; }
  .login-title-stripes i { width: 17px; }
  .login-message h1 { font-size: 42px; }
  .login-message p { flex-wrap: wrap; gap: 8px; max-width: 350px; margin-left: 0; font-size: 13px; }
  .login-panel { padding-right: 32px; padding-left: 12px; }
  .login-form-wrap { padding: 34px; }
  .login-card-heading { gap: 18px; }
  .login-card-heading > div { padding-left: 18px; }
  .login-card-heading h2 { font-size: 28px; }
  .login-card-heading p { font-size: 13px; }
  .login-float { border-radius: 11px; }
  .login-vehicle { left: 15%; width: 72%; }
}

@media (min-width: 901px) and (max-height: 780px) {
  .login-panel { padding-top: 72px; padding-bottom: 56px; }
  .login-form-wrap { min-height: 0; padding: 32px 36px; }
  .login-card-heading { margin: 4px 0 36px; }
  .login-notices { margin-top: -12px; margin-bottom: 20px; }
  .login-form :deep(.el-form-item) { margin-bottom: 22px; }
  .login-message { top: 148px; }
  .login-product-scene { bottom: 7%; height: 43%; }
  .login-vehicle { bottom: -22px; }
}

@media (max-width: 900px) {
  .login-page { display: block; min-height: 100svh; }
  .login-stage { display: flex; flex-direction: column; height: auto; min-height: 100svh; }
  .login-brand { position: relative; top: auto; left: auto; align-self: flex-start; margin: 26px 0 0 28px; }
  .login-brand img { width: 140px; }
  .login-visual { display: none; }
  .login-landscape { opacity: .6; }
  .login-panel { flex: 1; justify-content: center; padding: 38px 24px 64px; }
  .login-form-wrap { max-width: 520px; min-height: 0; padding: 44px; }
  .login-card-heading { gap: 22px; margin: 8px 0 42px; }
  .login-card-heading > div { padding-left: 22px; }
  .login-card-heading h2 { font-size: 30px; }
  .login-card-heading p { font-size: 15px; letter-spacing: .08em; }
  .login-admin-symbol { width: 58px; }
  .login-notices { margin-top: -14px; }
}

@media (max-width: 480px) {
  .login-brand { margin-left: 24px; }
  .login-panel { padding: 32px 16px 48px; }
  .login-form-wrap { padding: 32px 24px; border-radius: 24px; }
  .login-card-heading { gap: 17px; }
  .login-card-heading > div { padding-left: 17px; }
  .login-card-heading h2 { font-size: 27px; }
  .login-card-heading p { font-size: 13px; }
  .login-admin-symbol { width: 48px; }
  .login-form :deep(.el-form-item__label) { font-size: 16px; }
  .login-form :deep(.el-input__wrapper) { padding-right: 14px; padding-left: 14px; }
  .login-notices :deep(.el-alert) { padding: 9px 10px; }
  .login-submit { font-size: 21px; }
}
</style>
