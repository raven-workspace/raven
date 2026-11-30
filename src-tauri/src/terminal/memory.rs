//! Raven's allocator for libghostty-vt (terminal spec §6, SR-5 and SR-7; RAV-83): every block a session's terminal
//! asks for is locked against swapping (`mlock`) while it lives and zeroised before it is freed.
//!
//! It covers what libghostty-vt routes through the allocator a terminal is made with (`Terminal::new_in`): its
//! page-list nodes, tracked pins, compressed scrollback copies, and the formatter output Raven reads text and redraws
//! from, which holds a whole copy of the scrollback. It can't reach the pages that hold the cells themselves: Ghostty
//! takes those straight from the OS (`PageList.pageAllocator`, an `mmap` on Linux and a tagged `vm_allocate` on
//! macOS), so they aren't locked, and Ghostty unmaps them without zeroing them first. The OS clears them before any
//! reuse, so what's left can only linger in swap, hibernation or a crash dump (the terminal spec says how that's
//! covered).
//!
//! Locking can fail: Linux's default `RLIMIT_MEMLOCK` is small. Then the block is handed out unlocked, Raven warns
//! once per run, and the session carries on. Opening a session never fails over it.

use std::alloc::Layout;
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use libghostty_vt::alloc::Allocator;
use libghostty_vt::ffi;
use zeroize::Zeroize;

/// What one allocator has handed out and not yet taken back.
#[derive(Debug, Default)]
pub struct MemoryUse {
    bytes: AtomicUsize,
    blocks: AtomicUsize,
}

impl MemoryUse {
    /// Bytes handed out and not yet freed.
    pub fn bytes(&self) -> usize {
        self.bytes.load(Ordering::Relaxed)
    }

    /// Blocks handed out and not yet freed.
    pub fn blocks(&self) -> usize {
        self.blocks.load(Ordering::Relaxed)
    }
}

/// Locks pages against swapping, counting the live blocks on each, so freeing one block never unlocks a page another
/// still uses (`munlock` isn't counted: it unlocks the page whatever else is on it).
pub struct PageLocker {
    lock: unsafe fn(*const c_void, usize) -> bool,
    unlock: unsafe fn(*const c_void, usize),
    /// Per page (its address): how many live blocks touch it, and whether it is locked.
    pages: Mutex<BTreeMap<usize, (usize, bool)>>,
    warned: AtomicBool,
    /// How many times locking failed, for tests.
    refusals: AtomicUsize,
}

impl PageLocker {
    const fn new(lock: unsafe fn(*const c_void, usize) -> bool, unlock: unsafe fn(*const c_void, usize)) -> Self {
        PageLocker {
            lock,
            unlock,
            pages: Mutex::new(BTreeMap::new()),
            warned: AtomicBool::new(false),
            refusals: AtomicUsize::new(0),
        }
    }

    /// The one the app uses: the OS's `mlock` and `munlock`.
    fn os() -> &'static PageLocker {
        static OS: PageLocker = PageLocker::new(os_lock, os_unlock);
        &OS
    }

    fn pages(&self) -> MutexGuard<'_, BTreeMap<usize, (usize, bool)>> {
        self.pages.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Count a new block on its pages, locking those not locked yet.
    fn hold(&self, mem: *const u8, len: usize) {
        let mut pages = self.pages();
        let mut refused = false;
        for page in pages_of(mem, len) {
            let (blocks, locked) = pages.entry(page).or_insert((0, false));
            *blocks += 1;
            if !*locked {
                // SAFETY: `page` starts a page of the live block's mapping, which stays mapped while the block lives.
                *locked = unsafe { (self.lock)(page as *const c_void, page_size()) };
                refused |= !*locked;
            }
        }
        drop(pages);
        if refused {
            self.refused();
        }
    }

    /// Take a freed block off its pages, unlocking each no live block uses any more.
    fn release(&self, mem: *const u8, len: usize) {
        let mut pages = self.pages();
        for page in pages_of(mem, len) {
            let Some((blocks, locked)) = pages.get_mut(&page) else { continue };
            *blocks -= 1;
            if *blocks == 0 {
                if *locked {
                    // SAFETY: the page is still mapped: the block on it is only freed after this returns.
                    unsafe { (self.unlock)(page as *const c_void, page_size()) };
                }
                pages.remove(&page);
            }
        }
    }

    fn refused(&self) {
        self.refusals.fetch_add(1, Ordering::Relaxed);
        if !self.warned.swap(true, Ordering::Relaxed) {
            eprintln!(
                "raven: could not lock terminal memory against swapping (RLIMIT_MEMLOCK too low?); \
                 scrollback stays in memory unlocked"
            );
        }
    }

    /// Whether locking has failed this run, and the warning gone out.
    pub fn warned(&self) -> bool {
        self.warned.load(Ordering::Relaxed)
    }
}

/// SAFETY: `mem` and `len` name pages of a live mapping.
unsafe fn os_lock(mem: *const c_void, len: usize) -> bool {
    unsafe { libc::mlock(mem, len) == 0 }
}

/// SAFETY: `mem` and `len` name pages of a live mapping.
unsafe fn os_unlock(mem: *const c_void, len: usize) {
    unsafe {
        libc::munlock(mem, len);
    }
}

fn page_size() -> usize {
    static SIZE: OnceLock<usize> = OnceLock::new();
    // SAFETY: sysconf has no preconditions.
    *SIZE.get_or_init(|| usize::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).ok().filter(|&n| n > 0).unwrap_or(4096))
}

/// The start of every page `len` bytes from `mem` touch.
fn pages_of(mem: *const u8, len: usize) -> impl Iterator<Item = usize> {
    let page = page_size();
    let start = mem as usize & !(page - 1);
    let end = (mem as usize).saturating_add(len.max(1));
    (start..end).step_by(page)
}

/// The state an allocator's callbacks reach through its context pointer.
struct State {
    usage: Arc<MemoryUse>,
    locker: &'static PageLocker,
}

/// A libghostty-vt allocator that locks what it hands out and zeroises it on free. One per session's terminal, so its
/// `MemoryUse` says what that terminal still holds. It must outlive everything allocated with it: the terminal, and
/// any formatter or output made from it.
pub struct LockedAllocator {
    // Boxed so their addresses stay put: libghostty keeps a pointer to the allocator (`Bytes` frees through it), and
    // the allocator's context points at the state.
    raw: Box<Allocator<'static>>,
    state: Arc<State>,
}

impl LockedAllocator {
    pub fn new() -> Self {
        Self::with_locker(PageLocker::os())
    }

    fn with_locker(locker: &'static PageLocker) -> Self {
        let state = Arc::new(State { usage: Arc::default(), locker });
        let raw = ffi::Allocator { ctx: Arc::as_ptr(&state).cast_mut().cast(), vtable: &VTABLE };
        // SAFETY: the vtable is static, and `ctx` points at `state`, which this allocator keeps alive. Everything
        // allocated with it is dropped first (see `Screen`).
        let raw = Box::new(unsafe { from_raw(raw) });
        LockedAllocator { raw, state }
    }

    /// The allocator to hand libghostty-vt.
    ///
    /// # Safety
    ///
    /// The `'static` is a lie the caller keeps: everything made with the result must be dropped before `self`.
    pub unsafe fn ghostty(&self) -> &'static Allocator<'static> {
        // SAFETY: the box's address is stable for as long as `self` lives, which the caller guarantees is long enough.
        unsafe { &*std::ptr::from_ref::<Allocator<'static>>(&self.raw) }
    }

    /// What this allocator has handed out and not yet taken back, readable after it is gone.
    pub fn usage(&self) -> Arc<MemoryUse> {
        Arc::clone(&self.state.usage)
    }
}

impl Default for LockedAllocator {
    fn default() -> Self {
        Self::new()
    }
}

/// Wrap a raw libghostty allocator in the bindings' type.
///
/// TODO(RAV-83): libghostty-rs builds a custom `Allocator` only through its `allocator_api` feature, which needs Rust
/// 1.100. Once the toolchain has it, adapt a `std::alloc::Allocator` with `Allocator::from` and drop this.
///
/// # Safety
///
/// `raw.vtable` must point at a vtable that lives for `'static`, and `raw.ctx` at whatever its functions expect, for
/// as long as the result is used.
unsafe fn from_raw(raw: ffi::Allocator) -> Allocator<'static> {
    // `Allocator` is the raw struct and a zero-sized marker. With the same size and alignment, the raw struct can only
    // sit at offset 0 and fill it, so the two have one layout. The bindings' own `from_raw` copies it the same way.
    const _: () = assert!(size_of::<Allocator<'static>>() == size_of::<ffi::Allocator>());
    const _: () = assert!(align_of::<Allocator<'static>>() == align_of::<ffi::Allocator>());
    // SAFETY: same layout (above), and every bit pattern of two raw pointers is valid; the caller keeps them valid.
    unsafe { std::mem::transmute::<ffi::Allocator, Allocator<'static>>(raw) }
}

const VTABLE: ffi::AllocatorVtable = ffi::AllocatorVtable {
    alloc: Some(locked_alloc),
    // Never in place, so every resize goes through `alloc` and `free`, and the old block is zeroised too.
    resize: Some(no_resize),
    remap: Some(no_remap),
    free: Some(zeroing_free),
    reserved: [std::ptr::null_mut(); 4],
};

fn layout(len: usize, alignment: u8) -> Option<Layout> {
    let align = 1usize.checked_shl(u32::from(alignment))?;
    Layout::from_size_align(len, align).ok().filter(|l| l.size() > 0)
}

/// SAFETY (for the callbacks): `ctx` is the `State` of the `LockedAllocator` they were handed with, still alive.
unsafe fn state<'a>(ctx: *mut c_void) -> &'a State {
    unsafe { &*ctx.cast::<State>() }
}

// These run inside libghostty-vt, where a panic aborts: nothing in them may panic.
unsafe extern "C" fn locked_alloc(ctx: *mut c_void, len: usize, alignment: u8, _ret_addr: usize) -> *mut c_void {
    // Zig never asks for zero bytes; a zero-sized layout can't be allocated, so it is refused.
    let Some(layout) = layout(len, alignment) else { return std::ptr::null_mut() };
    // SAFETY: `layout` has a non-zero size.
    let mem = unsafe { std::alloc::alloc(layout) };
    if mem.is_null() {
        return std::ptr::null_mut();
    }
    let state = unsafe { state(ctx) };
    state.locker.hold(mem, len);
    state.usage.bytes.fetch_add(len, Ordering::Relaxed);
    state.usage.blocks.fetch_add(1, Ordering::Relaxed);
    mem.cast()
}

unsafe extern "C" fn zeroing_free(ctx: *mut c_void, mem: *mut c_void, len: usize, alignment: u8, _ret_addr: usize) {
    let Some(layout) = layout(len, alignment) else { return };
    if mem.is_null() {
        return;
    }
    // SAFETY: libghostty frees a block it was handed by `locked_alloc` with the same length and alignment, and never
    // uses it again.
    let block = unsafe { std::slice::from_raw_parts_mut(mem.cast::<u8>(), len) };
    #[cfg(test)]
    tests::before_zeroise(block);
    block.zeroize();
    #[cfg(test)]
    tests::after_zeroise(block);
    let state = unsafe { state(ctx) };
    state.locker.release(mem.cast(), len);
    state.usage.bytes.fetch_sub(len, Ordering::Relaxed);
    state.usage.blocks.fetch_sub(1, Ordering::Relaxed);
    // SAFETY: allocated by `locked_alloc` with this layout.
    unsafe { std::alloc::dealloc(mem.cast(), layout) };
}

unsafe extern "C" fn no_resize(
    _ctx: *mut c_void,
    _mem: *mut c_void,
    _old_len: usize,
    _alignment: u8,
    _new_len: usize,
    _ret_addr: usize,
) -> bool {
    false
}

unsafe extern "C" fn no_remap(
    _ctx: *mut c_void,
    _mem: *mut c_void,
    _old_len: usize,
    _alignment: u8,
    _new_len: usize,
    _ret_addr: usize,
) -> *mut c_void {
    std::ptr::null_mut()
}

#[cfg(test)]
pub(crate) mod tests {
    use std::cell::RefCell;

    use super::*;

    /// What a test watching this thread's frees saw: for each freed block, whether it held `marker` before it was
    /// zeroised, and whether it was all zeros after.
    #[derive(Default)]
    pub(crate) struct Watch {
        marker: Vec<u8>,
        pub(crate) frees: usize,
        pub(crate) held_marker: usize,
        pub(crate) not_zeroed: usize,
    }

    thread_local! {
        static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
    }

    /// Watch every block freed on this thread until `stop_watching`.
    pub(crate) fn watch_frees(marker: &[u8]) {
        WATCH.with(|w| *w.borrow_mut() = Some(Watch { marker: marker.to_vec(), ..Watch::default() }));
    }

    pub(crate) fn stop_watching() -> Watch {
        WATCH.with(|w| w.borrow_mut().take()).expect("watching")
    }

    pub(super) fn before_zeroise(block: &[u8]) {
        WATCH.with(|w| {
            if let Ok(mut w) = w.try_borrow_mut()
                && let Some(w) = w.as_mut()
            {
                w.frees += 1;
                if !w.marker.is_empty() && block.windows(w.marker.len()).any(|win| win == w.marker) {
                    w.held_marker += 1;
                }
            }
        });
    }

    pub(super) fn after_zeroise(block: &[u8]) {
        WATCH.with(|w| {
            if let Ok(mut w) = w.try_borrow_mut()
                && let Some(w) = w.as_mut()
                && block.iter().any(|&b| b != 0)
            {
                w.not_zeroed += 1;
            }
        });
    }

    fn ctx(a: &LockedAllocator) -> *mut c_void {
        Arc::as_ptr(&a.state).cast_mut().cast()
    }

    fn alloc(a: &LockedAllocator, len: usize, alignment: u8) -> *mut u8 {
        // SAFETY: the allocator's own callbacks, with its own context.
        let mem = unsafe { locked_alloc(ctx(a), len, alignment, 0) };
        assert!(!mem.is_null());
        mem.cast()
    }

    fn free(a: &LockedAllocator, mem: *mut u8, len: usize, alignment: u8) {
        unsafe { zeroing_free(ctx(a), mem.cast(), len, alignment, 0) };
    }

    #[test]
    fn a_freed_block_is_zeroised_before_it_is_released() {
        let a = LockedAllocator::new();
        let usage = a.usage();
        let mem = alloc(&a, 300, 4);
        assert_eq!(mem as usize % 16, 0, "aligned as asked");
        unsafe { std::ptr::copy_nonoverlapping(b"password=hunter2".as_ptr(), mem, 16) };
        assert_eq!((usage.bytes(), usage.blocks()), (300, 1));

        watch_frees(b"hunter2");
        free(&a, mem, 300, 4);
        let seen = stop_watching();
        assert_eq!((seen.frees, seen.held_marker, seen.not_zeroed), (1, 1, 0), "it held the secret, and was zeros");
        assert_eq!((usage.bytes(), usage.blocks()), (0, 0));
    }

    unsafe fn refuse(_: *const c_void, _: usize) -> bool {
        false
    }

    unsafe fn nothing(_: *const c_void, _: usize) {}

    #[test]
    fn a_refused_lock_hands_out_unlocked_memory_and_warns_once() {
        let locker: &'static PageLocker = Box::leak(Box::new(PageLocker::new(refuse, nothing)));
        let a = LockedAllocator::with_locker(locker);
        assert!(!locker.warned());
        let blocks: Vec<*mut u8> = (0..5).map(|_| alloc(&a, 64 * 1024, 3)).collect();
        for &mem in &blocks {
            // The memory works, locked or not.
            unsafe { mem.write_bytes(0x5a, 64 * 1024) };
        }
        assert!(locker.warned());
        assert!(locker.refusals.load(Ordering::Relaxed) >= 5, "every block tried");
        // Warned once: `warned` flips once, and only the first refusal prints.
        for mem in blocks {
            free(&a, mem, 64 * 1024, 3);
        }
        assert!(locker.pages().is_empty());
    }

    static LOCKS: AtomicUsize = AtomicUsize::new(0);
    static UNLOCKS: AtomicUsize = AtomicUsize::new(0);

    unsafe fn count_lock(_: *const c_void, _: usize) -> bool {
        LOCKS.fetch_add(1, Ordering::Relaxed);
        true
    }

    unsafe fn count_unlock(_: *const c_void, _: usize) {
        UNLOCKS.fetch_add(1, Ordering::Relaxed);
    }

    #[test]
    fn a_page_stays_locked_until_its_last_block_is_freed() {
        let locker: &'static PageLocker = Box::leak(Box::new(PageLocker::new(count_lock, count_unlock)));
        let a = LockedAllocator::with_locker(locker);
        // Two small blocks, very likely on one page; either way each page is locked once and unlocked once.
        let first = alloc(&a, 32, 3);
        let second = alloc(&a, 32, 3);
        let pages: std::collections::HashSet<usize> = pages_of(first, 32).chain(pages_of(second, 32)).collect();
        assert_eq!(LOCKS.load(Ordering::Relaxed), pages.len());
        free(&a, first, 32, 3);
        let held = locker.pages();
        assert!(pages_of(second, 32).all(|p| held.get(&p) == Some(&(1, true))), "the second block's pages stay locked");
        drop(held);
        free(&a, second, 32, 3);
        assert_eq!(UNLOCKS.load(Ordering::Relaxed), pages.len());
        assert!(locker.pages().is_empty());
    }

    #[test]
    fn the_os_locker_locks_a_block() {
        // On a machine with RLIMIT_MEMLOCK at 0 this only warns; either way the block is usable and freed.
        let a = LockedAllocator::new();
        let mem = alloc(&a, 4096, 12);
        unsafe { mem.write_bytes(1, 4096) };
        free(&a, mem, 4096, 12);
    }
}
