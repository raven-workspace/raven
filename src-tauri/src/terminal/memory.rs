//! Raven's allocator for libghostty-vt (terminal spec §6, SR-5 and SR-7; RAV-83): every block a session's terminal
//! asks for is locked against swapping (`mlock`) while it lives and zeroised before it is freed.
//!
//! libghostty-vt takes it through its `allocator_api` feature, as a `std::alloc::Allocator`. It covers everything
//! libghostty-vt routes through the allocator a terminal is made with (`Terminal::new_in`): the pages that hold the
//! cells, scrollback included, and its page-list nodes, tracked pins, compressed scrollback copies, and the formatter
//! output Raven reads text and redraws from, which holds a whole copy of the scrollback.
//!
//! The cell pages come through it only because Raven builds Ghostty with a patch (`src-tauri/ghostty`, RAV-174):
//! upstream, `PageList.pageAllocator` takes them straight from the OS (an `mmap` on Linux, a tagged `vm_allocate` on
//! macOS) and unmaps them without zeroing them. They are the page-aligned blocks (`PAGE_ALIGN` or more), and Ghostty's
//! page pool counts on fresh ones reading as zeros, as the OS's pages did, so those are handed out zeroed. Every
//! terminal must be made with this allocator for the same reason: libghostty-vt's default one (`Terminal::new`, which
//! is `malloc`) doesn't zero them.
//!
//! Locking can fail: Linux's default `RLIMIT_MEMLOCK` is small (8 MB), and a session's cell pages are most of its
//! memory, so a few sessions use it up. Then the block is handed out unlocked, Raven warns once per run, and the
//! session carries on; it is still zeroised when freed. Opening a session never fails over it.

use std::alloc::{AllocError, Layout};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use libghostty_vt::alloc::Allocator;
use zeroize::Zeroize;

/// Requests aligned this much or more are Ghostty's cell pages (it aligns them to the OS's smallest page, 4 KiB or 16
/// KiB), and are handed out zeroed.
const PAGE_ALIGN: usize = 4096;

/// What one allocator has handed out and not yet taken back.
#[derive(Debug, Default)]
pub struct MemoryUse {
    bytes: AtomicUsize,
    blocks: AtomicUsize,
    pages: AtomicUsize,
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

    /// Of those blocks, the cell pages: page-aligned, for Ghostty's page pool.
    pub fn pages(&self) -> usize {
        self.pages.load(Ordering::Relaxed)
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

/// Raven's allocator itself: what libghostty-vt calls into, adapted by its `allocator_api` feature.
struct Locked {
    usage: Arc<MemoryUse>,
    locker: &'static PageLocker,
}

// SAFETY: every block comes from the global allocator with the layout asked for, and stays valid, whoever holds the
// allocator, until `deallocate` is given it back. `grow` and `shrink` are the trait's own (allocate, copy, deallocate),
// so a block that moves has its old copy zeroised too. Nothing here may panic: it runs inside libghostty-vt, where a
// panic aborts.
unsafe impl std::alloc::Allocator for Locked {
    fn allocate(&self, layout: Layout) -> Result<NonNull<[u8]>, AllocError> {
        // Zig never asks for zero bytes, and a zero-sized layout can't be allocated: refused.
        if layout.size() == 0 {
            return Err(AllocError);
        }
        let page = layout.align() >= PAGE_ALIGN;
        // SAFETY: `layout` has a non-zero size. A cell page must read as zeros (the module comment says why).
        let mem = NonNull::new(unsafe { if page { std::alloc::alloc_zeroed(layout) } else { std::alloc::alloc(layout) } })
            .ok_or(AllocError)?;
        self.locker.hold(mem.as_ptr(), layout.size());
        self.usage.bytes.fetch_add(layout.size(), Ordering::Relaxed);
        self.usage.blocks.fetch_add(1, Ordering::Relaxed);
        if page {
            self.usage.pages.fetch_add(1, Ordering::Relaxed);
        }
        Ok(NonNull::slice_from_raw_parts(mem, layout.size()))
    }

    unsafe fn deallocate(&self, ptr: NonNull<u8>, layout: Layout) {
        // SAFETY: the trait's contract: `ptr` is a live block `allocate` handed out with `layout`, never used again.
        let block = unsafe { std::slice::from_raw_parts_mut(ptr.as_ptr(), layout.size()) };
        let page = layout.align() >= PAGE_ALIGN;
        #[cfg(test)]
        tests::before_zeroise(block, page);
        // Locked or not: a block whose pages couldn't be locked is zeroised all the same.
        block.zeroize();
        #[cfg(test)]
        tests::after_zeroise(block);
        self.locker.release(ptr.as_ptr(), layout.size());
        self.usage.bytes.fetch_sub(layout.size(), Ordering::Relaxed);
        self.usage.blocks.fetch_sub(1, Ordering::Relaxed);
        if page {
            self.usage.pages.fetch_sub(1, Ordering::Relaxed);
        }
        // SAFETY: allocated by `allocate` from the global allocator with this layout.
        unsafe { std::alloc::dealloc(ptr.as_ptr(), layout) };
    }
}

/// A libghostty-vt allocator that locks what it hands out and zeroises it on free. One per session's terminal, so its
/// `MemoryUse` says what that terminal still holds. It must outlive everything allocated with it: the terminal, and
/// any formatter or output made from it.
pub struct LockedAllocator {
    // Fields drop in order: the libghostty allocator, which borrows `locked`, before it. Both boxed so their addresses
    // stay put: libghostty keeps a pointer to the allocator (`Bytes` frees through it), and the allocator to `locked`.
    raw: Box<Allocator<'static>>,
    locked: Box<Locked>,
}

impl LockedAllocator {
    pub fn new() -> Self {
        Self::with_locker(PageLocker::os())
    }

    fn with_locker(locker: &'static PageLocker) -> Self {
        let locked = Box::new(Locked { usage: Arc::default(), locker });
        // SAFETY: the borrow is of a box this allocator owns, never moves out of, and drops only after `raw`.
        let borrowed: &'static Locked = unsafe { &*std::ptr::from_ref::<Locked>(&*locked) };
        LockedAllocator { raw: Box::new(Allocator::from(borrowed)), locked }
    }

    /// The allocator to hand libghostty-vt.
    ///
    /// # Safety
    ///
    /// The `'static` is a lie the caller keeps: everything made with the result must be dropped before `self`.
    pub unsafe fn ghostty(&self) -> &'static Allocator<'static> {
        // SAFETY: the box's address is stable for as long as `self` lives, which the caller guarantees is long enough.
        unsafe { &*std::ptr::from_ref::<Allocator<'static>>(&*self.raw) }
    }

    /// What this allocator has handed out and not yet taken back, readable after it is gone.
    pub fn usage(&self) -> Arc<MemoryUse> {
        Arc::clone(&self.locked.usage)
    }
}

impl Default for LockedAllocator {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::cell::RefCell;

    use super::*;

    /// What a test watching this thread's frees saw: for each freed block, whether it held `marker` before it was
    /// zeroised, and whether it was all zeros after; and of those blocks, the cell pages, and how many held anything.
    #[derive(Default)]
    pub(crate) struct Watch {
        marker: Vec<u8>,
        pub(crate) frees: usize,
        pub(crate) held_marker: usize,
        pub(crate) not_zeroed: usize,
        pub(crate) page_frees: usize,
        pub(crate) pages_held_data: usize,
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

    pub(super) fn before_zeroise(block: &[u8], page: bool) {
        WATCH.with(|w| {
            if let Ok(mut w) = w.try_borrow_mut()
                && let Some(w) = w.as_mut()
            {
                w.frees += 1;
                if !w.marker.is_empty() && block.windows(w.marker.len()).any(|win| win == w.marker) {
                    w.held_marker += 1;
                }
                if page {
                    w.page_frees += 1;
                    if block.iter().any(|&b| b != 0) {
                        w.pages_held_data += 1;
                    }
                }
            }
        });
    }

    /// An allocator whose locker only pretends, so a test knows which way locking went: every lock taken, or every
    /// one refused (as when `RLIMIT_MEMLOCK` is used up). Each has its own once-per-run warning.
    pub(crate) fn pretend_locking(grant: bool) -> (LockedAllocator, &'static PageLocker) {
        let lock = if grant { grant_lock } else { refuse };
        let locker: &'static PageLocker = Box::leak(Box::new(PageLocker::new(lock, nothing)));
        (LockedAllocator::with_locker(locker), locker)
    }

    unsafe fn grant_lock(_: *const c_void, _: usize) -> bool {
        true
    }

    /// The app's locker, which really calls `mlock`, for a test that limits it.
    pub(crate) fn os_locker() -> &'static PageLocker {
        PageLocker::os()
    }

    impl PageLocker {
        /// How many times locking failed.
        pub(crate) fn refusals(&self) -> usize {
            self.refusals.load(Ordering::Relaxed)
        }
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

    use std::alloc::Allocator as _;

    fn layout(len: usize, alignment: u8) -> Layout {
        Layout::from_size_align(len, 1 << alignment).unwrap()
    }

    fn alloc(a: &LockedAllocator, len: usize, alignment: u8) -> *mut u8 {
        a.locked.allocate(layout(len, alignment)).expect("allocated").cast::<u8>().as_ptr()
    }

    fn free(a: &LockedAllocator, mem: *mut u8, len: usize, alignment: u8) {
        // SAFETY: a block `alloc` handed out with this layout.
        unsafe { a.locked.deallocate(NonNull::new(mem).unwrap(), layout(len, alignment)) };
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
        assert!(locker.refusals() >= 5, "every block tried");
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
    fn a_page_aligned_block_is_handed_out_zeroed_and_counted_as_a_page() {
        let a = LockedAllocator::new();
        let usage = a.usage();
        // Like Ghostty's page pool: whole pages, aligned to the smallest page.
        let mem = alloc(&a, 64 * 1024, 14);
        assert_eq!(mem as usize % (1 << 14), 0, "aligned as asked");
        // SAFETY: a live block of 64 KiB.
        assert!(unsafe { std::slice::from_raw_parts(mem, 64 * 1024) }.iter().all(|&b| b == 0), "zeroed");
        assert_eq!((usage.pages(), usage.blocks()), (1, 1));
        let small = alloc(&a, 64, 3);
        assert_eq!((usage.pages(), usage.blocks()), (1, 2), "a small block isn't a page");

        unsafe { mem.write_bytes(0x41, 64 * 1024) };
        watch_frees(b"");
        free(&a, mem, 64 * 1024, 14);
        free(&a, small, 64, 3);
        let seen = stop_watching();
        assert_eq!((seen.page_frees, seen.pages_held_data, seen.not_zeroed), (1, 1, 0));
        assert_eq!((usage.pages(), usage.blocks(), usage.bytes()), (0, 0, 0));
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
